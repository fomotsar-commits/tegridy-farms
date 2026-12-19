# Tegridy CP-AMM — Solana AMM (Phase 0)

Tegridy Farms' own Solana AMM, so the protocol earns a **protocol fee on every swap
across every pool it hosts** (the "own the venue" model), with an external-routing
fallback for pairs we don't host well. Since 2026-11-11 a fee tier's keeper, once the vault
names one, is the one exception: see "The keeper's fee".

- **Fork base:** [`raydium-io/raydium-cp-swap`](https://github.com/raydium-io/raydium-cp-swap) — Raydium's CPMM (constant-product), **Apache-2.0**, audited, running billions in TVL.
- **Strategy:** copy the audited program **verbatim**; change the absolute minimum. Small diff = small re-audit = small new attack surface. (Consistent with the protocol's minimal-attack-surface mandate.)
- **Decision:** operator chose to build our own venue (Model B) on 2026-07-10, over being just an LP (Model A), knowing the cost (Rust + audit + ~$11.7M/mo break-even + Jupiter-invisible-until-integrated).

> **Status as of 2026-10-06: NOT AUDITED. LIVE on mainnet since 2026-09-29 at
> `EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT`, and it holds funded pools.**
>
> The notes below are this line's history, oldest first. Until 2026-10-06 the line still
> carried its 2026-08-19 wording, which said nothing here could run on any cluster and no
> funds were held. That stopped being true on 2026-09-29, when the restart was deployed. The
> professional audit this document asks for has not happened.
>
> Earlier still, this line said the fork had never been on mainnet, and that stopped being true
> on 2026-08-08, when it was deployed at `3ZvZXEBr21Kz7JeWFCeKv8Hyy8AzHqCSXNjif8QHPM9y`
> ahead of the audit this document gates on. It was **closed on 2026-08-13**: the
> ProgramData account is deleted, so the program cannot execute and that id can never be
> redeployed. Its `AmmConfig` never existed, so no pool was ever created and no user funds
> were ever at risk — see `docs/SOLANA_PROGRAM_FINDINGS_2026_08_15.md` for the verified
> account reads and the ~8.2M lamports left stranded.
>
> A restart is therefore a fresh deploy at a fresh id, with every PDA this fork owns
> re-derived, not a redeploy. Fund-holding deploy is still gated behind a professional
> audit (see §Audit) — a gate this project has already walked past once.
>
> **2026-09-26: the restart identities are in source, REGISTERED, NOT deployed.** The
> non-devnet `declare_id!` is `EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT` (a fresh
> keypair; absent on mainnet when read 2026-09-26), and both non-devnet authority
> constants are the Squads **vault PDA** `GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd`
> (owner rulings 2026-09-25). `diff-guard` was re-pinned for exactly these three lines.
>
> **2026-10-06: the source gained ONE instruction, `create_lp_metadata`** (owner ruling
> 2026-10-06; see "The one added instruction" below). The delta from upstream is no longer
> constants only, and `diff-guard` was re-pinned for it. The program was live on mainnet
> (since 2026-09-29, with funded pools) and at that date ran the binary built BEFORE this
> change: it could get the instruction only through an upgrade signed by the Squads vault.
>
> **2026-10-06, the same day: the on-chain security text moved to our own domain, in source.**
> The binary then on mainnet showed a contact that is another project's 404 and two links to
> a GitHub branch that no longer exists. The source now carries an email and links on
> `memetics.finance` (see "The on-chain security text" below). The owner delegated "one
> upgrade or two" that day and the answer was one: the same upgrade carries the instruction
> and this text. `diff-guard` was re-pinned for it.
>
> **2026-10-19: public `initialize` refuses fee tier 0, in source.** Only graduations open
> pools on the launch tier now (see "The launch-tier gate" below). It rides the same one
> upgrade, so the pack's program file is rebuilt. `diff-guard` was re-pinned for it.
>
> **Upgraded: mainnet runs the build that has all three.** The same one upgrade also carries
> the launch-tier gate of pull request #899 (public `initialize` refuses fee tier 0; its own
> section in this file, "The launch-tier gate in `initialize`"), as the owner ruled on
> 2026-10-19. The Squads vault upgraded the program to the build made from that source
> (sha256 `1e55bcdc…`, 725,176 bytes). It replaced the binary deployed on 2026-09-29
> (`88b98aa9…`, 691,640 bytes). The day, the slot and the transaction are recorded in one
> place: `MAINNET_RUNBOOK.md`, section 4b. It was the program's first upgrade, and neither
> build has been audited.
>
> **2026-10-24: rolled back, then upgraded again.** The vault's pre-staged roll-back, proposal
> #16, executed at 17:03:00 UTC (slot 460,927,956), and mainnet ran the 2026-09-29 build
> `88b98aa9…` again, without any of the three. Proposal #23 put `1e55bcdc…` back; its day, slot
> and transaction are in `MAINNET_RUNBOOK.md`, section 4b, under the roll-back.
>
> **2026-11-04: rolled back again, by mistake; 2026-11-06: upgraded a third time.** Roll-back #24
> put `88b98aa9…` back at 02:52:42 UTC, and proposal #31, with no roll-back staged beside it, put
> `1e55bcdc…` back at 15:13:03 UTC on 2026-11-06. Both are in section 4b too.

> **2026-11-03: the range-pool program's fee rules, one rule of our own, and upstream's own
> deletion of `MINT_WHITELIST`, in source.** Only a tier's fund owner collects the fund fee; a
> tier charges a trader more than 0 and at most 4%, and keeps at most 20% of its trade fee; the
> vault hands a tier's fund fee over only once (our own); the four stablecoins
> the list let in, and any coin with a support-mint record, now meet the same Token-2022 check
> as every coin. See "The fee rules and the coin check" below. They reach mainnet only with a
> later cp-swap upgrade built from this source, a vault proposal of its own: the planned redo
> to `1e55bcdc…` (#31) does not carry them. `diff-guard` was re-pinned for it.

> **2026-11-10: the swap guard, in source.** A fee tier can be set to take a swap only as an
> instruction of the transaction itself: one that another program calls is refused, unless the
> tier's keeper signs it. Off on every tier until the vault switches it on, and the vault can
> switch it off again. See "The swap guard" below. It reaches mainnet with the next cp-swap
> upgrade built from this source, which also carries the fee rules of 2026-11-03.
> `diff-guard` was re-pinned for it.

> **2026-11-11: the keeper's fee, in source.** A fee tier's keeper, the one signer the swap
> guard already names, swaps on that tier free of the trade fee and the creator fee. Everyone
> else pays as before. Nobody is free until the vault names a keeper. See "The keeper's fee"
> below. The upgrade proposed on 2026-11-11 (proposal #32, build `01fe923b…`) was built from
> the source before this and does not carry it: it needs a cp-swap upgrade of its own after
> that one. `diff-guard` was re-pinned for it.

> **2026-11-14: the keeper can resign, in source.** A fee tier's keeper can give the role up
> itself, at once, signing alone, so a stolen keeper key is switched off without waiting on a
> vault proposal and its 48-hour lock. Only a wallet's key may be named keeper, and every change
> of keeper or swap guard is logged. See "The keeper resigns" below. It ships in the one swap-pool
> upgrade of 2026-11, with the fee sweep (build `3f36e8ad…`, which first enlarges the program):
> the keeper-fee build (`9f0150e3…`, proposal #35) does not carry it. `diff-guard` was re-pinned
> for it.

> **2026-11-15: the fee sweep, in source.** Anyone may move one owner's whole share of a pool to
> that owner's own token accounts (`sweep_fees`, a third added instruction): the protocol owner's
> share and the fund owner's are separate calls since 2026-11-20, so neither owner can stop the
> other's. The program derives every destination itself, so the caller chooses only the owner,
> and the hand collects are unchanged. With it, the venue's cut lands in the vault and the
> island's in the Workshop without a vault proposal each time (owner ruling 2026-11-15). See "The
> fee sweep" below. Its first form, one call for both owners (`987bdb2e…`), is never installed:
> on 2026-11-20 the owner chose one upgrade straight to the per-owner form, which also carries the
> keeper's resignation. `diff-guard` was re-pinned for it.

> **Upgraded again: mainnet runs the build with the fee rules and the swap guard.** The Squads
> vault's proposal #32 upgraded the program to the build made from this source at the merge of
> pull request #1177 (sha256 `01fe923b…`, 714,776 bytes). The build before it, `1e55bcdc…`, is
> the roll-back build now. The guard was off on every tier at the upgrade; the vault's proposal
> #33, approved in the same sitting, switches it on for both tiers. That build does not carry
> the keeper's fee of 2026-11-11 (above), which needs an upgrade of its own. The day, the slot and
> the transaction are recorded in `MAINNET_RUNBOOK.md`, section 4b. Neither the fee rules nor the
> guard has been audited.

> **Upgraded again: mainnet runs the build with the keeper's fee.** The Squads vault's proposal
> #35 upgraded the program to the build made from this source at the merge of pull request
> #1198 (`c24947dfb`; sha256 `9f0150e3…`, 715,224 bytes). The build before it, `01fe923b…`, is
> the roll-back build now. The vault's proposal #34, approved in the same sitting, names the
> venue's price robot `9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz` keeper of both tiers: from
> then on its own swaps there pay no trade fee and no creator fee, and everyone else pays as
> before. The day, the slot and the transaction are recorded in `MAINNET_RUNBOOK.md`, section
> 4b. The keeper's fee has not been audited.

---

## The entire code diff from upstream

Exactly **four authority/identity constants** across **two files** (`lib.rs` and
`instructions/admin/create_support_mint_associated.rs`), **plus one added instruction**,
`create_lp_metadata`, all of it in `lib.rs`, **plus one added refusal** in
`instructions/initialize.rs` (since 2026-10-19: public `initialize` refuses fee tier 0, see
"The launch-tier gate" below), **plus the fee rules and the coin check** of 2026-11-03
(`collect_fund_fee.rs`, `update_config.rs`, `states/config.rs`, `utils/token.rs` and the
`create_amm_config` checks in `lib.rs`; see "The fee rules and the coin check" below),
**plus the swap guard** of 2026-11-10 (one refusal at the top of `swap_base_input.rs` and of
`swap_base_output.rs`, two fields of `states/config.rs` taken from upstream's padding, two
settings in `update_config.rs`, one error in `error.rs`; see "The swap guard" below),
**plus the keeper's fee** of 2026-11-11 (the rates `swap_base_input.rs` and
`swap_base_output.rs` hand to the fee arithmetic, chosen by `swap_fee_rates` in
`states/config.rs`; see "The keeper's fee" below), **plus the keeper's resignation** of
2026-11-14 (a second added instruction, `resign_keeper`, in `lib.rs`, sent directly since
2026-11-15, see "The Solana audit's checks" below; the wallet check on
naming a keeper and two logged events in `states/config.rs` and `update_config.rs`; two errors
in `error.rs`; one dependency, `solana-curve25519`, already compiled into the program through
anchor-spl; see "The keeper resigns" below), **plus a ceiling on a tier's pool-opening fee**
of 2026-11-15 (`MAX_CREATE_POOL_FEE` in `states/config.rs`, checked by `create_amm_config` in
`lib.rs` and by `update_config.rs` param 5), **plus a check on whom a fee collection pays**
of the same day (`collect_protocol_fee.rs` and `collect_fund_fee.rs`; both in "The Solana
audit's checks" below), **plus the fee sweep** of 2026-11-15 (a third added instruction,
`sweep_fees`, in `lib.rs`; one logged event in `states/config.rs`; two errors in `error.rs`; no
new dependency: the associated-token-account derivation comes from anchor-spl, which the
program already builds with, and the transfer-fee reading is `utils/token.rs`'s own; see "The
fee sweep" below).
**No other code**: all swap, curve, and fee math is byte-identical to upstream (the guard
refuses a swap before any of it runs, or leaves it alone; for the keeper, the same arithmetic
is handed a rate of 0), and no other upstream instruction is changed. After the fork,
**no external party retains any authority on this program**; every authority is the Tegridy
admin/treasury.

Two pieces of text differ as well, and both are in the hashed delta: the program's on-chain
security text (the `security_txt!` macro at the top of `lib.rs`, see "The on-chain security
text" below) and the `description` line of `Cargo.toml`. Neither is code, but the security
text is compiled into the binary, so changing it changes the binary's hash.

| Constant (file) | Upstream (Raydium, mainnet arm) | Tegridy — mainnet arm (committed) | Tegridy — devnet arm | Purpose |
|---|---|---|---|---|
| `declare_id!` — `lib.rs` | `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C` | `EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT` | `BvBkt84ZiKmiPSuWrdefxbxPTX5YiLnU6YEGtY6pDodL` | our program address |
| `admin::ID` — `lib.rs` | `GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ` | `GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd` (Squads vault PDA) | `GgE6AfEH2AVSrKGckyKMzC6mhtXWiAn39EzAikAsWq5a` | create_config / update_config / update_pool_status + fallback fee collector |
| `create_pool_fee_reveiver::ID` — `lib.rs` | `DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8` (WSOL acct) | `2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa` (the vault's WSOL ATA) | `27AC7YwwAULHQcQXGErV7rHMsLZAUBWF6ozDNhSpTQE9` | flat pool-creation fee recipient — **must be a WSOL token account**, not a wallet |
| `create_support_mint_associated_owner::ID` — `create_support_mint_associated.rs` | `Rayv2LG4tFSMizZhMP8aSUYxDPjV8qJtx2NQY9RKYZy` | `GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd` (Squads vault PDA) | `GgE6AfEH2AVSrKGckyKMzC6mhtXWiAn39EzAikAsWq5a` | alt authority for the Token-2022 support-mint allowlist (was Raydium's key; now ours) |

The devnet values are keypairs in `keys/` (gitignored). The admin one is also a mainnet
wallet: see the note under the minimality check below.

### The on-chain security text (2026-10-06)

`lib.rs` opens with a `security_txt!` macro. Its text is compiled into the binary, and
explorers show it on the program's page. Upstream's names Raydium. Ours has always named us,
and upstream's `auditors:` line is deliberately gone, because that audit does not cover this
fork. Since 2026-10-06 the source says:

| Field | Value |
|---|---|
| `name` | `tegridy-cp-amm` |
| `project_url` | `https://memetics.finance` |
| `contacts` | `email:fomotsar@gmail.com,link:https://memetics.finance/.well-known/security.txt` |
| `policy` | `https://memetics.finance/source/solana/tegridy-amm/SECURITY.md` |
| `source_code` | `https://memetics.finance/source/solana/tegridy-amm` |
| `preferred_languages` | `en` |

Why these values. The email works even when our site is down, so it comes first. Every link
is on our own domain. The two `/source` links are redirects in `frontend/vercel.json` to
whichever git host holds the code, so a host move is one edit there and never another program
upgrade. **Never put a git-host URL in this macro.** The email is the `Contact:` of
`frontend/public/.well-known/security.txt`. If that changes, the macro must follow, and that
is a new binary.

**The program on mainnet has carried this text since its third upgrade (2026-11-06), from its
first upgrade until the roll-back of 2026-10-24, and from 2026-11-03 until the roll-back of 2026-11-04** (`MAINNET_RUNBOOK.md`, section 4b). Until then the binary deployed on 2026-09-29 carried `https://memetic.fun` as
its project (now another project's site), a contact link that is a 404 there, and two links
to GitHub's `main` branch, which no longer exists. Read on 2026-10-06: the text, from the
release's copy of that binary, whose sha256 (`88b98aa9…`) was the program's on chain; and
the three links, which all answered 404. Only an upgrade could change it, and it rode the
same upgrade as `create_lp_metadata`. To-do `O-0929-10` in `docs/TODO_OPERATOR.md` stays
open until someone has seen the new values on an explorer's security tab.

### The one added instruction: `create_lp_metadata` (2026-10-06)

**Why it exists.** A pool's lp token is a classic SPL mint with no name record, so a wallet
lists it as an unknown token with no name and no picture. Metaplex only creates that record
when the mint authority signs, and the mint authority of every lp mint is this program's own
address (`AUTH_SEED`). No wallet can sign as that address, so only the program can ask.
Upstream Raydium CPMM has no such instruction, which is why this is an addition and not a
resync.

**What it does.** One call to Metaplex `create_metadata_accounts_v3`, signed by `AUTH_SEED`.

| | |
|---|---|
| Who may call it | Anyone. The caller pays the record's rent and Metaplex's creation fee. |
| Arguments | None. The caller cannot choose a word. |
| Name / symbol | `Memetics Pool Share` / `MEM-LP`, fixed in the program |
| Link | `https://memetics.finance/mint/<lp mint address>.json`, built in the program |
| Which mint | `lp_mint` must be the mint recorded in `pool_state` (`IncorrectLpMint` otherwise), and `pool_state` must be a pool account this program owns |
| Who can edit the record later | `admin::ID` (the Squads vault on mainnet), with a plain Metaplex update. The program has no update path. The record is mutable. |
| How often | Once per pool. Metaplex refuses a second record for the same mint. |
| What it costs the caller | The record's rent plus Metaplex's flat fee: 13,733,800 lamports (about 0.0137 SOL) on mainnet, from the rent read on 2026-10-06 (3,733,800) and Metaplex's 10,000,000, measured that day by simulating the Metaplex call. That SOL goes into the record. Nothing else moves. |

**"Anyone may call" set the order of the rollout.** From the first slot after the upgrade
landed, a stranger could call this for any pool, the two flagship pools included. Wallets and
indexers fetch the link at once and keep what they get for as long as they choose. So the link
had to answer before the UPGRADE executed, not merely before our own two calls: both
flagship files, and the JSON default for every other mint, live on `memetics.finance` and
checked from outside. `MAINNET_RUNBOOK.md` ("4b. The create_lp_metadata upgrade") made that a
gate on the upgrade proposal itself. It holds for good: those files must stay up, because a
record can be created, and its link fetched, at any time.

**Every pool can wear the house name.** Anyone can open a pool of any two tokens and then
call this. That pool's share token is then named `Memetics Pool Share`, links to our domain
and lists our vault as its editor. Nobody can be robbed through it: a share redeems for what
is in that pool and nothing else. Raydium CLMM is in the same position with its position
tokens. It is why the default file for an unknown mint must stay plain: no pair name, nothing
that reads as us vouching for the pool, and a line saying it is a share of a pool anyone can
open.

**The editor role is copied into each record and stays there.** `admin::ID` is read once,
when a record is created. If a later upgrade moves `admin::ID`, or the upgrade key is given
up, every record already created keeps the old vault as its editor. So hand the records over
with a Metaplex update BEFORE retiring a vault. A Metaplex update can also turn "mutable" off
for good, so every rename is simulated first and keeps the record mutable. What the editor can
do, read from Metaplex's source (we have not run the update path yet): change the name, the
symbol, the link and the creators list, hand the role on, or freeze the record. It cannot
move, mint or freeze the token, and it is less than the upgrade power the same vault holds.

**Where the code came from.** The two helpers are Raydium CLMM's `get_metadata_data` and
`initialize_metadata_account` (`raydium-io/raydium-clmm` @
`ed7c84a54ced59c55981780546adb0b4583dcf85`, `programs/amm/src/instructions/open_position.rs`,
Apache-2.0, the same Anchor 0.32.1). What differs from that source: the words; the editor is
`admin::ID` and not the signing address; the editor does not sign; the record is mutable; no
creator is listed; and both helpers are `#[inline(never)]`, so each keeps its own small stack
frame. No dependency was added: upstream's `Cargo.toml` already turns on anchor-spl's
`metadata` feature.

**The one thing a reviewer must hold it to.** `AUTH_SEED` also owns every pool vault, and it
signs the inner call. That call gets six accounts and no remaining account. Four are fixed by
this program's checks: the lp mint and `AUTH_SEED` (read-only in their own slots), the editor
and the System program. **The caller picks the other two: the payer, which must sign, and the
record slot, which this program does not check.** A caller can put a vault, the lp mint, the
token program or `AUTH_SEED` itself in the record slot, and the program passes it on writable,
beside that signature. The vaults stay out of reach for two reasons, and neither is a check of
ours:

1. **The runtime.** A program can only call a program it was handed, with accounts it was
   handed. Moving tokens out of a vault needs the vault and the token program in the same
   call. Neither can sign, so each could only sit in the record slot, and there is one record
   slot. (Agave v4.3.0, `program-runtime/src/invoke_context.rs`,
   `prepare_next_cpi_instruction`.)
2. **Metaplex.** The program on mainnet has no upgrade authority, and it refuses every wrong
   record slot. An account that already holds data (a vault, the lp mint, a pool, a token
   account, the token program) is refused with 199 before Metaplex calls anything; a
   Token-2022 vault with 153. An empty wrong address (`AUTH_SEED` itself, the Squads vault,
   another mint's record) is refused with 5. The only program Metaplex ever calls here is the
   System program.

What that leaves, so nobody has to find it: with `AUTH_SEED` in the record slot, that address
is writable and signing in the inner call, so lamports someone had sent to it would rest on
Metaplex's refusal alone (the address had no account when read on 2026-10-06, and the vaults
are separate accounts). And the payer signs, so what the payer is charged also rests on
Metaplex (measured: the rent plus a flat 10,000,000 lamports).

We did not add our own check of the record address. Raydium CLMM leaves it to Metaplex too,
and a check would add code to the one instruction that signs as the owner of every vault. A
reviewer who disagrees should say so: the check is one address derived from
`["metadata", Metaplex id, lp_mint]`.

`frontend/scripts/solana-localnet/prove-lp-metadata.mjs` runs all of this on a local validator
against copies of the real mainnet pools: the inner call's account list; twenty-five refused
calls, each by its own error (twelve by this program's checks, eleven by Metaplex, two by the
System program), eleven of them the hostile record slots and payers above; a pool whose
shares were all burned; and every vault, lp mint and pool account byte-identical afterwards.

**Mainnet history of this table, so nobody repeats it.** The binary deployed 2026-08-08 at
the now-spent `3ZvZXEBr21Kz7JeWFCeKv8Hyy8AzHqCSXNjif8QHPM9y` had the Squads **multisig
account** `EVGSnRZFWqjCaWR7z2xKbSXnuddY8upevEQK5HFmj6NK` as `admin::ID` — an account that can
never sign, so `create_amm_config` was uncallable and nothing could graduate. Source then
moved `admin::ID` to the single operator-held key `Dcjink4RGNUBpRVV4AX8mzxNLpUF2ik5h8Em6usv7kZ7`
while leaving the support-mint owner on the multisig (a dead fallback). The restart
(2026-09-25 rulings) puts BOTH on the vault PDA: system-owned, 0 bytes, signs through a
Squads vault transaction, pays rent from its own lamports — so it must be funded before
`create_amm_config`. Neither `3ZvZXEBr…`, `Dcjink4…` nor `EVGSnRZ…` may appear in a mainnet
binary; `scripts/verify-program-constants.mjs` carries them as FORBIDDEN.

Verify the minimality of the diff at any time (also enforced automatically by `solana-ci.yml`):
```bash
git clone https://github.com/raydium-io/raydium-cp-swap /tmp/up && git -C /tmp/up checkout 78f254e
diff -rq /tmp/up/programs/cp-swap/src programs/cp-swap/src   # 7 files differ: lib.rs, collect_fund_fee.rs, create_support_mint_associated.rs, update_config.rs, initialize.rs, states/config.rs, utils/token.rs
```
That shows WHICH files differ, not what changed inside them, and `lib.rs` holds the whole
dispatcher and, since 2026-10-06, the added instruction. The CI guard therefore also hashes
the delta itself against a pinned value and prints it on every run: read that print, not this
file list.

The current devnet values (`BvBkt84Z…`, `GgE6AfEH…`) are keypairs in `keys/` (gitignored,
never committed). `BvBkt84Z…` has no mainnet account. **`GgE6AfEH…` is not throwaway**: the
same key signed on mainnet on 2026-09-01 (two Streamflow reward-pool top-ups). Its leftover
0.052 SOL went back to the owner on 2026-10-26 (tx `5Rw92nE2…`), so it now holds nothing.
Read on 2026-10-25, it holds no mainnet authority: it is admin of no Streamflow stake or reward
pool and upgrade authority of no program. Treat its file as a real wallet key anyway.

### The launch-tier gate in `initialize` (2026-10-19)

**What it does.** Public `initialize` refuses fee tier 0 with upstream's own `NotApproved`
(6000). Five added lines beside upstream's `disable_create_pool` check; no upstream line
changed. No account, argument or error code changes, so the IDL is byte for byte the same.

**Why.** Tier 0 (`BHMteE8u…`) is the launch tier: no opening fee, a 0.25% trade fee. Only
graduations should land there. Before this, anyone calling the program directly could open a
pool on it and skip the 0.15 SOL opening fee and the 1% public tier (`CapqvAA9…`). The site
already refused tier 0 (`intent.ts`); the program did not. Read on mainnet at slot
458,890,755: no pool on tier 0, seven on tier 1, so the gap was never used.

**What still opens pools on tier 0.** `initialize_with_permission`, untouched. Only accounts
the admin (the Squads vault) granted a `Permission` can call it. Mainnet holds one (read
2026-10-19, slot 458,897,459): `5H38YE…`, for tegridy-launch's migration authority
`BS8oMxW2…`. Graduation keeps working. Pools already on tier 0 keep trading.

**How it was proved, 2026-10-19.**

| run | chain | result |
|---|---|---|
| `tests/tegridy-launch-migration.test.ts` (CI's migration-rehearsal), pre-fix build | local, CI's patched build | the new case fails: `expected '' to include 'NotApproved'`; the other 4 pass |
| the same, fixed build | the same | 5 of 5, graduation onto tier 0 included |
| upgrade rehearsal | local, mainnet-shaped: the live binaries `88b98aa9…` and `a3c41afa…` at their mainnet ids, tiers 0 and 1 read from mainnet that day, a test key standing in for the vault | before: a stranger opens a tier-0 pool and pays nothing. Enlarge 33,536 bytes, upgrade to the fixed build with auto-extend off. After: tier 0 refused (6000, `initialize.rs:208`), also with no preflight; the same pair opens on tier 1 and pays 0.15 SOL; the pre-upgrade tier-0 pool still swaps; the live launcher graduates onto tier 0 (creator-fee capable, LP burned, no opening fee). 12 of 12 checks. |

The mainnet build is `cargo build-sbf -- --locked` (cargo-build-sbf 2.3.0, platform-tools
v1.48, rustc 1.84.1) on a clean `git archive`. The same build of trunk before this change
gives the 2026-10-06 build (724,688 bytes), byte for byte the upgrade pack's file of that
day, so the toolchain matches the pack's. With this change it gives `1e55bcdcb10c39ee9678efb697b453cb23415621bded4968c01950629de4fd22`
(725,176 bytes). `scripts/verify-program-constants.mjs --roster cp-swap` passes on it.

#### Upgrade runbook (owner)

As written before the execute. **The owner ruled on 2026-10-19: one upgrade.** Combined with
the pending upgrade (`create_lp_metadata` and the security text, MAINNET_RUNBOOK.md §4b and its
pack), it adds no proposal of its own: one 48-hour wait and one buffer. Shipped later on its
own, it would have cost a second wait, a second ~3.7 SOL buffer and a pack of its own. The pack
moved to `1e55bcdc…` on 2026-10-20 (MAINNET_RUNBOOK.md §4b, "The build moved"). The steps below
are the combined path.

1. **Merge this change first, then the pack takes the new file.** The pack's earlier file (the
   2026-10-06 build, 724,688 bytes) lacks the gate, and its checksums, buffer check and
   rehearsal numbers change with the file.
   Build the new file from the merge commit, twice, from clean copies; both must be
   `1e55bcdc…`, 725,176 bytes, if nothing else in `programs/cp-swap/` or `Cargo.lock` moved.
   A different hash: find out why before going on.
2. **The enlarge grows by 488 bytes.** Mainnet's program holds 691,640 bytes (read
   2026-10-19, slot 458,894,898). The new file needs **33,536** more (the old pack file needed
   33,048). The pack's enlarge step reads the number itself. At that day's rent (5,080
   lamports a byte) the extra 488 bytes cost about 0.0025 SOL.
3. **The buffer** holds 725,213 bytes: 3.685 SOL of rent at slot 458,896,223, returned to the
   spill account when the upgrade executes. Hand its authority to the vault, read it back and
   hash it, exactly as the pack does today.
4. **The proposal**, then the 48-hour wait, then approve and execute, as the pack says.
5. **After it executes** (read-only, no key): the program's bytes hash to `1e55bcdc…`; a
   public `initialize` on tier 0 simulated from any wallet that holds both tokens is refused
   with 6000 `NotApproved`; the pack's trade simulations through both pools still pass.

**Roll-back** is the pack's roll-back file, the binary mainnet ran before the upgrade,
`88b98aa9…`. It removes
the gate and `create_lp_metadata` together, and it is a vault proposal with the same 48-hour
wait.

### The fee rules and the coin check (2026-11-03)

From the Solana audit of 2026-11-03 (CA-1 / DO-11, CA-3 / CM-1, CP-05 / RU-01 / TK-2, TK-1 / CL-08,
PARI-4). Each is a deletion or the range-pool program's own rule (`solana/tegridy-clmm`, owner
ruling of 2026-10-20), carried over, except two checks of our own: a trade fee of 0 is refused,
and the vault hands a tier's fund fee over only once (owner, 2026-11-03; the range-pool
program's copy follows in its own round).

| Rule | Where | Before |
|---|---|---|
| Only the tier's fund owner collects the fund fee (the island's Workshop on both live tiers). | `collect_fund_fee.rs`: upstream's `\|\| owner == admin::ID` deleted | the vault could collect the island's share directly, to any account |
| The vault hands a tier's fund fee over once, while it still holds it (`create_config` makes the vault the fund owner). After that it can never point it anywhere else, itself included; only a program upgrade can move it. The owner's words, 2026-11-03: "no we should ask the island for an address to route their share". | `update_config.rs` param 4 (`set_new_fund_owner`) | the vault could point a tier's fund fee at itself by proposal, collect, and point it back |
| A tier charges a trader at most 4% of a swap, its trade and creator fees together, and its trade fee is never 0 (what the tier is set to; since 2026-11-11 its keeper pays none, see "The keeper's fee"). Two exceptions, as on range pools: a fee is rounded up to the coin's smallest unit, so a very small swap can pay more than 4%, and a Token-2022 coin's own transfer fee comes on top. | `create_amm_config` (`lib.rs`) and `update_config.rs` params 0 and 7; `MAX_FEE_RATE_NUMERATOR` in `states/config.rs` | up to 99.9999%; a 0 fee made every swap into a public pool revert (`split_creator_fee` divides by the two rates' sum) |
| A tier keeps at most 20% of its trade fee for the protocol and fund owners together; the creator fee is the creator's alone. Range pools keep at most 16%; here it is 20% because the launch tier's split, set by the island split's proposal (`frontend/scripts/addresses.json`, fee settings 0), is 130,000 + 70,000. The 1% tier's is 104,000 + 56,000. | the same places; `MAX_PROTOCOL_AND_FUND_FEE_RATE` | up to 100% |
| The four Token-2022 stablecoins in upstream's `MINT_WHITELIST` (USDP, GYEN, ZUSD, PYUSD, each with a permanent delegate their issuer controls) meet the same extension check as every coin. Upstream deleted the list itself (raydium-cp-swap `59fb845`); this is that deletion. | `utils/token.rs` | let in by name, whatever their extensions |
| A support-mint record no longer lets a coin skip that check. The record and its two instructions stay, so the interface is upstream's, but `is_supported_mint` ignores it. The range-pool program's copy changed the same day. | `utils/token.rs` | the vault could let any Token-2022 coin in, a permanent delegate or a transfer hook included |

**What it changes on chain, once upgraded.** Read 2026-11-03 (slot 464,983,351): two tiers, both
inside every ceiling (the launch tier sits exactly on the 20% one); no support-mint record; no
pool holding one of the four stablecoins; 18 of the 19 pools owe the Workshop a fund fee, which
only it can collect. Both tiers' fund fee already belongs to the Workshop, so after the upgrade
neither can be pointed anywhere else: the island confirms that address is the one it wants for
good before this upgrade is proposed. If it names another, that re-point executes before the
upgrade does. After the upgrade a re-point is refused with 6001 `InvalidOwner`, whose message
is upstream's "Input account owner is not the program address". Moving the launch
tier's split down to 104,000 + 56,000 takes two changes, in either order. Order matters only
when one rate goes up while the pair sits at 20%: lower the other first, in the same proposal.
The IDL's instructions, accounts and errors are the same; one account's doc line changes
(`collect_fund_fee`'s owner). The swap maths is untouched.

**In the same release as the upgrade, not before** (each describes the program on chain): the
site's `frontend/src/lib/solana/lp/tokenSafety.ts`, which says the pool program accepts the four
stablecoins by name (its block stays; only the reason changes); the operator script's pre-sign
checks in `frontend/scripts/tegridy-launch-operator.mjs` (copy the three new asserts in); the
registry text in `frontend/scripts/addresses.json`; `MAINNET_RUNBOOK.md`'s fee bound,
fallback-collector and param 4 lines (param 4 hands a tier's fund fee over only once); the
site's vault-powers paragraph and its comment in `frontend/src/components/solana/lp/SolanaLpSection.tsx`
(the vault no longer moves or collects the island's share), and the comment in
`frontend/src/lib/solana/lp/earnCopy.test.ts` that the vault can point it back; and the
committed `idl/raydium_cp_swap.json` (the doc line above).

**How it was proved, 2026-11-03.** Every new test was run against a copy with the fixes
undone, and only the controls passed there.

| run | result |
|---|---|
| unit tests (`cargo test --lib`, now run by CI's `build` job): six on the fee helpers in `update_config.rs` and four on its fund-fee hand-over, four on `is_supported_mint`, three on how each live tier splits a swap's fee (`states/config.rs`) | 27 of 27 with upstream's ten. Fixes undone: the seven that guard the first fixes fail; with the hand-over check alone removed, its three refusal tests fail; the controls pass. Each mutant that breaks only what a boundary or split test pins also fails it: a ceiling one unit low on the creator path and on the fund path, the venue's share rounded up, the venue's and the island's rates swapped, and the hand-over check comparing with the tier's protocol owner instead of the admin |
| `tests/cp-swap-fee-rules.test.ts` (CI's migration-rehearsal job), on a local validator, both builds made as that job makes them (Solana 2.3.0, Anchor 0.32.1, this wallet as admin): `create_amm_config`'s checks and the collect rule, which a unit test cannot reach, and the one hand-over as a real instruction | 8 of 8. Fixes undone: the five that guard a fix fail (each refused tier made; the admin collects the fund fee), the control passes. Hand-over check alone removed: its two tests fail (the second hand-over goes through), the other six pass |
| the range-pool program's own test of its `is_supported_mint` | 2 of 2. Fix undone: the guard fails, the control passes |

### The swap guard (2026-11-10)

Owner, 2026-11-10: "we need to protect our pools from all arb bots". Measured that day on the 25
pools (24 hours, 204 swaps, each transaction read in full): 120 were arbitrage bots (three
programs: `GLCNMEV6…`, `LiveiNLx…`, `1oan39me…`), and every one of them reached this program
from inside the bot's own program (a cross-program call). The other 84, two visitors' wallets
and the venue's own price robot, were instructions of their transaction itself. Their
transactions held only this program, the token programs, the associated-token program, the
System Program, ComputeBudget and Lighthouse.

| Rule | Where | Before |
|---|---|---|
| A fee tier holds a swap guard, 0 (off) or 1 (on), and a keeper. Both sit in what upstream left as padding, so the account is the same 236 bytes and every tier on chain reads as off, with no keeper, until the vault sets them. | `states/config.rs`: `swap_guard` (byte 116), `keeper` (byte 124), `padding` now 10 words | 15 words of padding |
| With the guard on, a swap must be an instruction of the transaction itself (stack height 1). One that another program calls is refused with 6015 `SwapNotDirect`, unless the tier's keeper signs it. The all-zero key, which every tier starts with, is no keeper. `swap_base_input` and `swap_base_output` alike; deposits, withdrawals and every other instruction are untouched. | `AmmConfig::refuses_swap`, called first in `swap_base_input.rs` and `swap_base_output.rs`, reading `get_stack_height()` | a swap ran wherever it was called from |
| Only the admin (the vault) sets them: `update_amm_config` param 8 takes 0 or 1 and refuses anything else (6003 `InvalidInput`); param 9 takes the keeper as the first remaining account (the System Program's address clears it; none handed in is 6003). | `update_config.rs` | params 0 to 7 |
| One new error, last in the list, so every code before it keeps its number. | `error.rs`: 6015 `SwapNotDirect`, "This pool's swaps must be sent directly, not called by another program" | 6014 was the last |

The swap, curve and fee maths is untouched: the guard runs before any of it, and either
refuses the swap or leaves it alone. No account list changes, so every client (the site, the
robot, the Jupiter SDK) sends the same instruction as before. The check costs every swap one
more syscall (reading the stack height, about 100 compute units), guard on or off: a client
that pins a swap's compute limit to exactly what one uses today would need that much more.
The site and the robot both leave room.

**What it changes on chain, once upgraded.** Nothing, until the vault switches a tier's guard
on (a proposal of its own: `update_amm_config(8, 1)` on the tier; all 25 pools read
2026-11-10 are on fee setting 1). Fee setting 0, the launch tier, held no pool that day, but
a coin that graduates from the launchpad opens its pool there: that tier needs the same
proposal, or those pools are not guarded. Read on mainnet the same day, both tiers hold
zeros in bytes 116 to 236: guard off, no keeper. From the switch-on, on that tier's pools:

- A wallet that sends its own swap trades as before: same fee, same price, same limits.
- A swap sent from inside another program is refused. Today that is the three bots above and
  nobody else. It is also every aggregator (Jupiter calls a pool from inside its own
  program), every trading bot or app that routes through its own program, and every
  smart-contract wallet: a Squads vault's swap is a call from the Squads program. None of
  these traded in these pools in the 24 hours read.
- The venue's robot is not affected and needs no keeper: it sends each swap as an
  instruction of its own transaction (27 of 27). The keeper exists for a robot that later
  trades through a program of its own; until the vault names one, the rule is the same for
  everybody.
- It is a deterrent with a known edge, not a wall. A bot rewritten to send this program's
  swap as its own instruction, beside its other legs or as one transaction of a Jito bundle,
  is not refused. Listing an aggregator later means letting its program through, which this
  version cannot do per caller (it needs the instructions sysvar, an account-list change).
- The vault switches it off the same way (`update_amm_config(8, 0)`), with no upgrade.

**In the same release as the upgrade, not before** (each describes the program on chain): the
committed `idl/raydium_cp_swap.json` and its hash in
`frontend/src/lib/launcher/solana/write/idl.test.ts` (the tier's two fields, the error); the
site's error table `frontend/src/lib/solana/cpswap/errors.ts` (6015 and its words); the lines
a visitor reads before adding liquidity or opening a pool, which say how this program differs
from Raydium's (`frontend/src/components/solana/lp/LpDisclosures.tsx`,
`SolanaLpSection.tsx`, tied by `src/test/poolProgramCopy.test.ts`); the Jupiter SDK's
fixture `jupiter-sdk/tests/fixtures/memetics.so` and the hash its parity test pins;
`MAINNET_RUNBOOK.md` and the registry text in `frontend/scripts/addresses.json`. This
upgrade is also the first to carry the fee rules of 2026-11-03, with their own list above.

**Before these pools are listed on an aggregator.** The Jupiter SDK gives no quote for a
tier whose guard is on (`jupiter-sdk/src/lib.rs`), since every such route would be refused
on chain. Before a listing, either the guard goes off on the tier listed, or the program lets
that aggregator's program through (the account-list change named above).

**How it was proved, 2026-11-10.** The validator runs were made as CI's migration-rehearsal
job makes them (the test wallet as admin, a throwaway program id), on Agave 3.1.11 with
Anchor 0.32.1; CI runs them on 2.3.0.

| run | result |
|---|---|
| unit tests (`cargo test --lib`): six on `refuses_swap` and the account's size (`states/config.rs`), one on the guard's setting (`update_config.rs`) | 34 of 34 with the 27 before |
| `tests/cp-swap-swap-guard.test.ts` on a local validator, with `tests/cpi-caller` (a test-only program that calls the program it is handed) as the other program: guard off, a called swap goes through; on, a wallet's own swap goes through and a called one is refused, both kinds, with nothing moved; the keeper alone is let through; the System Program's address clears it; only the admin sets either, the guard only to 0 or 1; with the guard on, a deposit and a withdrawal another program calls still go through; the refusal carries the number 6015; off again, as upstream | 9 of 9 |
| the same file against the same build with `refuses_swap` made always false | the three refusals fail (the called swap goes through); the six controls pass |
| `node solana/guards/provenance.mjs cp-swap` after the re-pin | upstream plus the reviewed patch: 37 files compared, 11 patched |

### The keeper's fee (2026-11-11)

Owner, 2026-11-11: "charge 0 fees for our bot". The bot is the venue's own price robot, which
closes the gaps between these pools and the outside market. At the tier's 1% fee it can take
only gaps wider than that fee plus the outside pool's; the rival bots of 2026-11-10 (see "The
swap guard") pay the same fee and reach a gap first. Free of the fee, the robot can close
every gap down to the outside pool's own fee, and takes what a faster bot leaves behind.

| Rule | Where | Before |
|---|---|---|
| A swap the tier's keeper signs pays no trade fee and no creator fee, so no protocol or fund share either (both are parts of the trade fee). The pool moves along its curve and nothing is set aside. `swap_base_input` and `swap_base_output` alike. | `AmmConfig::swap_fee_rates` (and `is_keeper`, which `refuses_swap` now uses too) in `states/config.rs`, called in both swap files | the keeper was let through the guard and paid like anyone |
| Everyone else pays the tier's trade fee and the pool's creator fee, as upstream. With no keeper named (the all-zero key every tier starts with), nobody is free. | the same | |
| The keeper is the one the swap guard reads: `update_amm_config` param 9, the vault's alone. The System Program's address clears it. No new setting, field or error. | `update_config.rs`, unchanged | |

**Why the keeper's creator fee is taken on the output.** A public pool takes its creator fee on
both tokens, so on the input (`CreatorFeeOn::BothToken`). On the input, upstream's arithmetic
splits the fee by the sum of the two rates (`curve/fees.rs` `split_creator_fee`), and with
both at 0 that divides by 0: every swap of the keeper's would fail with 6006
`ZeroTradingTokens`, on every one of these pools. On the output, a rate of 0 takes 0. So the
keeper's rates are (0, 0, on the output), and no line of the fee arithmetic changes. The
swap's event still names the pool's own setting.

**Who it costs.** The keeper's swaps pay the pool nothing, so those swaps earn its liquidity
providers nothing, the venue (protocol share) nothing and the island (fund share) nothing.
On a launch-tier pool, its coin's creator gets no creator fee from them either, if the vault
names the keeper there too. On 2026-11-10 the main liquidity provider was the venue's own
wallet `6JMP6…` in most pools (GRR/SOL 100%, BOBO 93%, GROYPER 88%), but not in BIG BRAIN/SOL
(9%): there, most of what the robot no longer pays came to other people's liquidity.

**The key it rests on.** The keeper is a hot key: the robot signs with it from the computer it
runs on. Whoever holds that key also trades free of the fee, and can call the pool from a
program of its own while the guard is on. Free of the fee, wrapping a visitor's swap between
two trades of its own costs it nothing. Until the vault names another keeper or clears it
(a proposal, and the multisig's 48 hours), that stays open. The tier's other settings do not
depend on the key. Free of the fee, the key can also move a pool's price and back inside one
transaction for rounding dust, where anyone else pays about 2% for the round trip: nothing
should take these pools' spot price or their observations as a price feed.

**Name only the robot's own wallet, never a program's address.** Param 9 takes any address
and checks nothing about it (on the builds up to `9f0150e3…`; since 2026-11-14 the source
refuses a program's address: see "The keeper resigns"). A program-derived address that a shared program signs with (an
aggregator's routing authority, say) would make every swap through that program free and let
it through the guard. Before the proposal, check that the key is an ordinary wallet's (on the
ed25519 curve, as no program-derived address is) and that it is the robot's. The robot signs
only its own transactions; a program it calls in one of them gets its signature for that
call, as with any signer, so the robot calls only programs it already trusts with its funds.

**What it changes on chain, once upgraded.** Nothing, until the vault names a keeper on a tier
(`update_amm_config(9)` with the robot's wallet, a proposal of its own, per tier). Then, on
that tier's pools, the robot's swaps are free and nobody else's change. To end it, the vault
names the System Program's address.

**With that upgrade, not before:** the committed IDL and its hash (the keeper's doc line and
`update_amm_config`'s change); the lines a visitor reads before adding liquidity or opening a
pool and "The program" (`LpDisclosures.tsx`, `SolanaLpSection.tsx`,
`VenueProgramCard.tsx`, tied by `src/test/poolProgramCopy.test.ts`), which must say that the
venue's robot pays no fee where the vault has named it; and the robot itself, which prices a
trip with our pools' fee and must read the keeper to price its own swaps at 0 (until then it
only skips trips that would now pay). The Jupiter SDK quotes routers, never the keeper:
nothing changes there.

**How it was proved, 2026-11-11.** The same way as the swap guard's (Agave 3.1.11, Anchor
0.32.1, the test wallet as admin, a throwaway program id).

| run | result |
|---|---|
| unit tests (`cargo test --lib`): five on `swap_fee_rates` in `states/config.rs`, among them that upstream's arithmetic with both rates at 0 on the input fails, and that the keeper's swap of either kind is the bare curve step with no fee | 39 of 39 with the 34 before |
| `tests/cp-swap-keeper-fee.test.ts` on a local validator, a public pool on a 1% tier: with no keeper, the would-be keeper pays the fee and its shares; only the admin names it; then its swaps, both kinds and both directions, are checked to the unit against the curve with nothing set aside, while a stranger's pay the fee and its shares; on the same pair's pool on another tier the keeper still pays; the same with the guard on; the System Program's address ends it | 8 of 8 |
| `tests/cp-swap-fee-rules.test.ts` and `tests/cp-swap-swap-guard.test.ts` against the same build | 8 of 8 and 9 of 9 |
| the keeper file against the same build with the keeper's creator fee left on the input | the two keeper-free tests fail, with 6006 `ZeroTradingTokens`; the controls pass |
| the keeper file against the same build with the exemption undone | the two keeper-free tests fail; the controls pass |
| `node solana/guards/provenance.mjs cp-swap` after the re-pin | upstream plus the reviewed patch: 37 files compared, 11 patched |

### The keeper resigns (2026-11-14)

The contract audit of 2026-11-14 found that the keeper above is a hot key that only a vault
proposal can clear: a stolen key would trade free, and wrap every visitor's swap between two
free trades of its own, for at least the 48 hours of the lock. It also found that param 9
named any address and logged nothing.

| Rule | Where | Before |
|---|---|---|
| The tier's keeper can give the role up itself, signing alone: `resign_keeper` sets the tier's keeper to the all-zero key, as the vault's param 9 would, but at once, with no proposal and no lock. One transaction can carry one instruction per tier it keeps. | `resign_keeper` and `ResignKeeper` in `lib.rs`, the second instruction this fork adds | only the vault cleared it, behind the lock |
| Nobody else can resign it: not a stranger, not the vault; not twice; not on a tier with no keeper (6016 `NotKeeper`). It changes that one field of that one tier: the guard, the other tiers, every lamport and token stay as they were. A thief with the key can resign too, which only ends the thief's own advantage; naming a keeper stays the vault's alone. | the `is_keeper` constraint on `ResignKeeper` | |
| The vault names only a wallet's key: a key on the ed25519 curve, as no program-derived address is (6017 `KeeperNotAWallet`). The all-zero key still clears it. On chain the check is the runtime's own curve syscall, through `solana-curve25519`, a crate the program already compiled through anchor-spl's Token-2022 code; solana-pubkey's own `is_on_curve` panics on chain, so it cannot be used. | `may_name_keeper` in `states/config.rs`, called by `set_keeper` in `update_config.rs` | any address |
| Every change of keeper or guard is logged: `KeeperChanged` (the tier, the keeper before and after, and whether the keeper itself resigned) and `SwapGuardChanged` (the tier and its new setting). | `states/config.rs`, emitted in `update_config.rs` and `resign_keeper` | nothing was logged |

**What the robot does with it.** Nothing, day to day. If its key may have leaked, it signs one
`resign_keeper` per tier it keeps, in one transaction. Its swaps then pay the fee like
anyone's, and the guard refuses them from inside another program, until the vault names a new
keeper.

**What it changes on chain, once upgraded.** Nothing for anyone but a keeper. The account is
the same 236 bytes. Every number of the errors and every event before is kept. It ships in the
one swap-pool upgrade of 2026-11, with the fee sweep (build `3f36e8ad…`): the keeper-fee build
(`9f0150e3…`, proposal #35) does not carry it.

**How it was proved, 2026-11-14.** The same way as the swap guard's (Agave 3.1.11, Anchor
0.32.1, the test wallet as admin, throwaway program ids, one validator holding each build).

| run | result |
|---|---|
| unit tests (`cargo test --lib`): `may_name_keeper` agrees with solana-pubkey's own `is_on_curve` on 1,000 keys, both kinds; refuses 64 program-derived addresses, the program's own vault signer and the mainnet vault; `set_keeper` names a wallet, clears it, and refuses a program's address leaving the tier as it was | 44 of 44 with the 39 before |
| the same with `may_name_keeper` made to say yes to anything | the two refusal tests fail |
| `tests/cp-swap-keeper-resign.test.ts` on a local validator: the vault's guard and keeper changes are logged with the keeper before and after; while named, the keeper swaps free and is let through the guard; a program's address is refused with 6017 and nothing changes; a stranger and the vault are refused with 6016; the keeper resigns alone, as the only signer and the fee payer, and the tier logs who resigned with the guard still on; then its swaps pay the fee and the guard refuses them from inside a program; its other tier is untouched; it cannot resign twice and nobody can resign a tier with no keeper; it gives up both tiers in one transaction of its own; the vault clearing a keeper is logged as the vault's | 10 of 10 |
| `tests/cp-swap-fee-rules.test.ts`, `tests/cp-swap-swap-guard.test.ts` and `tests/cp-swap-keeper-fee.test.ts` against the same build | 8 of 8, 9 of 9 and 8 of 8 |
| the resignation file against trunk's build (no `resign_keeper`, param 9 unchecked, no events) | 7 fail; the 3 controls pass |
| the resignation file against the build with `resign_keeper`'s keeper check removed (anyone may resign) | 3 fail: a stranger resigns the keeper, so the keeper's own resignation then logs the wrong keeper, and a tier with no keeper can be "resigned"; the 7 others pass |
| `node solana/guards/provenance.mjs cp-swap` after the re-pin, and `key-guard.mjs` over every copy | upstream plus the reviewed patch: 37 files compared, 11 patched; no outside key |
| the mainnet binary, `cargo build-sbf -- --locked` with CI's Solana 2.3.0 | 721,488 bytes, sha256 `ef001114…`: it fits the program's 725,176 bytes of room on mainnet (3,688 to spare), so the upgrade needs no enlarge. Trunk's source built the same way gives `9f0150e3…` (715,224 bytes), #35's build, byte for byte. This build is never installed: the resignation ships inside the sweep's build (below) |

### The Solana audit's checks (2026-11-15)

Findings of the Solana audit of 2026-11-15, in the same build as the resignation. Each is a
refusal: the account layouts, every error number and every event stay as they were.

| Rule | Where | Before |
|---|---|---|
| Only a resignation sent directly counts (CPS-13). The keeper signs routes other programs build, so a program handed its signature could otherwise end the role. `resign_keeper` refuses one that another program calls, even with the keeper's signature, by the swap guard's own test: the instruction's stack height. Refused with 6016 `NotKeeper`, whose message now says so. A wallet resigning directly is unaffected, and a keeper is always a wallet. | `resign_keeper` in `lib.rs` | any program the keeper's signature was handed to could resign it |
| A tier charges at most 1 SOL to open a pool (CPS-08), beside the two fee ceilings of 2026-11-03. Both live tiers sit far below it: 0 on the launch tier and 0.15 SOL on the 1% tier (read on mainnet 2026-11-15, slot 469,818,879). It does not protect graduations, which stop at a launch-tier fee above about 0.02 SOL (see the threat model). | `MAX_CREATE_POOL_FEE` in `states/config.rs`, checked by `create_amm_config` (`lib.rs`) and `update_config.rs` param 5 | any amount, set by a vault proposal |
| A protocol or fund fee collection never pays into a token account owned by the pool program's vault authority (`AUTH_SEED`) (CPS-09). That authority owns both vaults of every pool, and a fee paid into a vault becomes that pool's LPs' money, not the venue's or the island's. Refused with 6008 `InvalidVault`, upstream's own error, naming the receiver. | both receivers of `collect_protocol_fee.rs` and of `collect_fund_fee.rs`; the fee sweep's two (below) | any token account the collector named |

`collect_creator_fee` needs no such check: it pays only the creator's own associated token
accounts, which the program derives and checks, and no pool's vault is an associated account.

**How it was proved, 2026-11-16.** On one PC (WSL: cargo 1.94, cargo-build-sbf 3.1.11, Anchor
0.32.1); the two chain files run in CI's migration-rehearsal job.

| run | result |
|---|---|
| unit tests (`cargo test --lib`): the resignation at stack height 1, and refused at 2, 3 and 5 with the tier keeping its keeper (`lib.rs`, the height set through solana-sysvar's syscall stubs); the opening fee through both instructions' own entry points, 1 SOL plus one lamport refused, 1 SOL, 0.15 SOL and 0 accepted (`update_config.rs`) | 49 of 49 with the 44 before |
| the same with each check undone, one at a time: the stack-height check removed, or made to refuse height 1 too; either ceiling check removed, or made strict; the ceiling one lamport higher | each one fails the test that pins it (8 of 8); with all three fixes undone, exactly the 3 new refusal tests fail |
| `tests/cp-swap-keeper-resign.test.ts`: the keeper's resignation sent through `tests/cpi-caller` with its signature is refused with 6016 and the keeper stays named; its own direct resignation still goes through. `tests/cp-swap-fee-rules.test.ts`: each collection into either vault of the pool, or into a token account the vault authority owns, is refused by the check on that receiver, all eight tried before the verdict; every fee is still owed; each collector, paid into its own accounts, gets exactly what was owed | in CI on the pull request |
| `provenance.mjs cp-swap` after the re-pin, `key-guard.mjs` over every copy, `provenance.mjs --pr-files` | 37 files compared, 12 patched; no outside key; the re-pin rule holds |
| the mainnet binary, `cargo build-sbf -- --locked` | 723,808 bytes, sha256 `5c717f6b…`: it fits the program's 725,176 bytes of room (1,368 to spare). The same tool gives the previous build `ef001114…` (721,488 bytes), CI's hash for it, byte for byte |

### The fee sweep (2026-11-15; one owner per call since 2026-11-20)

Every swap sets aside the protocol's and the fund's shares of its fee inside the pool's own
vaults, and upstream lets only their owners collect them, by hand. On mainnet the protocol owner
is the Squads vault (2 of 2, 48-hour lock), so the venue's share had never been collected: $11.60
waited in 28 pools on 2026-11-15, and the island's $5.87. The owner's ruling that day: every fee
of the venue lands in the treasury by itself.

**How money moves.** On the 1% tier, 10.4% of each trade fee is the venue's (the protocol owner,
the vault) and 5.6% the island's (the fund owner, the Workshop); the pool's LPs keep the rest. A
sweep moves one owner's whole share of one pool out of the pool's vaults into that owner's own
token accounts, and sets that owner's counts to zero. The LPs' money, the curve and the price do
not move. The caller pays the network fee, and the rent of any destination it opens first: that
rent stays in the account, which is the owner's.

| Rule | Where | Before |
|---|---|---|
| Anyone may call `sweep_fees(fund)` on a pool, paying only the network fee. `fund` false moves the protocol owner's share, true the fund owner's. Each call names only that owner's two token accounts and zeroes only its two counts, so a broken, handed-over or frozen account of one owner never stops the other's sweep. An amount of 0 moves nothing; a sweep with nothing set aside still succeeds. | `sweep_fees`, `SweepFees`, `fee_owner` and `sweep_pool_fees` in `lib.rs`, the third instruction this fork adds | only the owners, by hand (`collect_protocol_fee`, `collect_fund_fee`), to accounts they choose; from 2026-11-15 to 2026-11-20, in source only, one call that moved both owners' shares or neither |
| The caller chooses only which owner. The pool's own fee tier names that owner; each destination must be its associated token account for the coin, under the token program that owns the coin, derived in the program; and it must still belong to that owner (a classic token account's owner can be handed over, and a handed-over one is refused). Anything else: 6018 `NotFeeOwnersAccount`. As the hand collects (audit CPS-09, above), no destination may be held by the pool program's vault authority, even if a tier names it as an owner: 6008 `InvalidVault`. The tier and both vaults must be the pool's own. | the `address` and `constraint` lines on `amm_config`, the two vaults and the two destination accounts of `SweepFees` | |
| A destination with a delegate or a close authority is refused: 6020 `FeeAccountNotOwnerOnly`. A delegate could take what lands in the account, and a close authority on a wrapped-SOL account could close it and take all its SOL. Only the account's owner can set either, so the refusal stops only that owner's sweep, of every pool with that coin; the other owner's sweep is unaffected. It lasts until the delegate is revoked (the owner can) and the close authority is set back to none, which only the key that holds it can do: the owner cannot, and cannot close the account either. If that key is gone, the owner collects its share of those pools by hand, into another account. | the last `constraint` on each destination account of `SweepFees`; `error.rs` | such a destination was paid like any other |
| The protocol owner's share is swept only while that owner is the admin (`admin::ID`: the vault on mainnet, which both live tiers name, read 2026-11-20). Otherwise the sweep is refused with 6019 `ProtocolOwnerNotAdmin`, and the admin or that owner collects by hand, as upstream allows. So an owner named by mistake (`update_config.rs` param 3 takes any key, unsigned) is never paid by a stranger's sweep. The fund owner's share needs no such rule: param 4 names it once only, while the admin still holds it, and its hand collect has no admin fallback anyway. | the `constraint` on `amm_config` in `SweepFees`; `error.rs` | |
| A coin that takes a transfer fee now on its share (`utils/token.rs` `get_transfer_fee`, the program's own reading) is left: its count stays and none of it moves, while the other coin of that share still moves. A taxed coin's shares then move only by their owner's hand collect, at a time the owner chooses. | `sweep_pool_fees` in `lib.rs` | |
| A coin whose destination is frozen, or whose pool vault is frozen, is left the same way: its count stays and none of it moves, while the other coin of that share still moves. Only the coin's issuer can freeze an account (on mainnet, USDC's and USDT's can). A frozen destination leaves only its owner's share of that coin; a frozen vault leaves both owners' shares of it. Once the account is thawed, the next sweep pays it. | `sweep_pool_fees` in `lib.rs` | the transfer failed, so that owner's whole sweep of the pool did, for both coins |
| Nothing else moves: not the other owner's share, the creator fee, the curve's tokens, the lp supply or the tier, and the price does not move, since the curve reads the vaults less every share set aside (`pool.rs` `vault_amount_without_fee`). Destinations that do not exist yet are created first by the caller (the associated token account program's CreateIdempotent); this program creates no account. | `sweep_pool_fees` in `lib.rs`; `utils/token.rs` skips an amount of 0 | |
| Every sweep is logged: `FeesSwept` (the pool, which owner, that owner, what moved of each coin and what stays set aside). A taxed or frozen leg shows that coin's amount as 0 and what was owed as left. What moved is what arrived, since a sweep never moves a coin whose transfer takes a fee. Anyone can log one that moves nothing, and another program can print a look-alike line: a reader of logs counts only events printed inside this program's own call, or reads the token balances instead. | `states/config.rs`, emitted in `sweep_pool_fees` | |

**What the program checks for delegates, close authorities and frozen accounts (the owner's
ruling, 2026-11-21, "Fix in the program").** It reads each destination and vault on every call,
whoever sends it: a sweep never pays into an account with a delegate or a close authority, and
a frozen account no longer fails a sweep. Only an owner can stop its own sweep: an account it
hands over (6018), or gives a delegate or a close authority (6020), refuses that owner's sweep
of the pool, both coins, while the other owner's still goes through. So does a Token-2022 account
it sets to require a memo on every transfer in (MemoTransfer): Token-2022 then refuses any amount
of that coin moving in (its error 36, NoMemo), so the owner's sweep of a pool fails whenever that
coin moves; an amount of 0 is never sent, so it does not. A coin's issuer can freeze
an account, but that leaves only that coin's leg counted: a frozen destination leaves its
owner's share of the coin, a frozen pool vault both owners' shares of it, and every other leg
still moves.

**What it changes on chain, once upgraded.** Nothing for any swap, deposit or withdrawal. The
hand collects keep working exactly as before. The accounts are the same sizes, and every error
and event number the program has on mainnet today is kept. New on chain, against today's
program: errors 6016 to 6020, and the events `KeeperChanged`, `SwapGuardChanged` and
`FeesSwept`. The first form's `FeesSwept` (both owners, four amounts) lived in source only and is
never installed. The daily job reads the installed form back after each sweep (pool, side, owner,
then what moved and what was left of each coin), and a test holds its reader to the order
`states/config.rs` declares: the event and the reader change together.

**Who runs it.** A daily job (`.github/workflows/venue-sweep.yml`) with a wallet that holds only
gas money, so neither the vault nor the island has to sign anything. It lists only real pools and
sends the venue's sweep and the island's as separate transactions, each only when that owner's
own share passes the floor ($0.50, kept by the owner's ruling of 2026-11-21, counting SOL, USDC,
USDT and the island's five coins: a pool of other coins is named and left to hand collects, as is
one with a coin that takes a transfer fee). When Jupiter cannot be read, the island's coins count
nothing, one summary line names them with the reason, and the run stays green (the owner's
ruling, 2026-11-21). A destination counts as open only when its coin's own token program owns
it. The job opens only the vault's missing accounts (their rent stays the venue's); it sweeps the
island's share only where the Workshop already holds both of that pool's accounts, and its
summary names the missing ones for the island to open.

Every run reads the vault's own SOL, USDC and USDT accounts and every listed pool's own two in
paced requests of up to 100 accounts each (one today), and names a delegate, a close authority or a freeze on any of them that day,
whether or not a side is due (the owner's ruling, 2026-11-21). On the vault's, a delegate, a close
authority or a frozen USDC or USDT fails the run, as does an account handed to another owner or
one that requires a memo. A frozen pool account of USDC or USDT fails it in a pool where the venue
holds a share of that coin. Anything else is only named.

Just before a pool's sides go, the job reads the pool again with every account their sweeps
touch, and goes by the counts as they stand then. It follows the program's rules above (the
owner's rulings of 2026-11-21: "Fix in the program", and the Workshop's own account settings
hold back only the island's side, named). A destination with a delegate or a close authority, or
one handed to another owner, holds that side back and names it, owed or not, since the program
refuses it; one that requires a memo holds it back when its coin would move. A coin that side is
owed whose destination or pool account is frozen is left in the pool and named with that
account, on a side that waits too: it counts nothing toward the floor, and the other coin is sent
when it passes on its own. On the vault's side each of these also fails the run (a freeze only of
USDC or USDT), whether the other coin is sent or the side waits. On the Workshop's side none of
them does: a refusal of the island's sweep for these settings (6018, 6020, Token-2022's 36, or
Anchor's 3012 for an account that does not exist), in its simulation or on chain, is named, not a
failure. Any other refusal fails the run, and on the vault's side so does each of these.

After a sweep lands, the job reads its transaction back and writes the row from that sweep's own
`FeesSwept`: what moved and what was left of each coin. It counts only one printed by this
program itself, in its own call, for that pool, side and owner. A sweep it cannot read back
keeps the counts read before the send, is named "not read back", and fails the run, so its
signature is looked up. The job pays 5,000 lamports for each sweep it sends, the island's
included, and its summary says what it paid and what its key holds.

**How it was proved, 2026-11-20 and 2026-11-21**, for one owner per call (the first form's
proofs are in pull request #1282), on the build that also carries the resignation and the audit's
checks (WSL: Solana 2.3.0, Anchor 0.32.1, the test wallet as admin, throwaway program ids). A row
dated 2026-11-20 ran on that day's build, before the two rules of 2026-11-21.

| run | result |
|---|---|
| `tests/cp-swap-sweep-fees.test.ts` on a local validator: each owner's sweep, by a stranger, pays that owner exactly its counts and zeroes them while the other share stays set aside, the curve and the creator fee do not move, and `FeesSwept` logs it; an empty sweep succeeds; for each owner and each coin, four wrong destinations and a handed-over account are refused with 6018 and nothing moves; for each owner, a destination with a delegate, a close authority or both is refused with 6020 and nothing moves, its coin classic, Token-2022 or wrapped SOL, as token 0 and as token 1, and once undone it is paid; a handed-over account stops only its owner's sweep, both ways round; a protocol owner that is not the admin is refused with 6019 while the island's sweep and the admin's hand collect still work; a fund owner that is the vault authority is refused with 6008; Token-2022 and classic coins each go to their own program's account, on both sides, with the Token-2022 coin as token 0 and as token 1; a 3% coin, as token 0 and as token 1, stays counted while the other coin moves; a frozen destination, the coin as token 0 and as token 1, leaves its owner's share of that coin counted while the other coin moves and `FeesSwept` logs it as left, the other owner is paid both coins, and once thawed it is paid; a frozen pool vault leaves that coin for both owners, and once thawed it is paid; another pool's tier or vault is refused. Each refusal must carry its name and its number together | 22 of 22, with the fee rules 9, swap guard 9, keeper fee 8 and resignation 11 on the same build: 59 of 59 |
| the same 22 tests against the 2026-11-20 program (its source built with the same test ids) | 7 fail, exactly the new ones: a destination with a delegate, a close authority or both is paid, and a frozen destination or vault, with the coin as token 0 or as token 1, fails that owner's whole sweep (spl-token's 0x11); the other 15 pass, the both-slot tests among them |
| 2026-11-20: the file's 13 tests then, against trunk's program (the first form, through an adapter for its one call) | 7 of 13 fail, each a rule added then; the other 6 hold checks the first form already had |
| the sweep file (its 21 tests then) against 13 copies of this build, each with one rule broken and built on its own: the delegate check removed, on coin 0 and on coin 1; the close-authority check removed, on coin 0 and on coin 1; the frozen-destination rule removed; the frozen-vault rule removed; the frozen rule read from the other coin's accounts; the transfer-fee rule broken for coin 0 alone, and for coin 1 alone; the transfers of coin 0 alone, and of coin 1 alone, made through classic Token always; the destination of coin 0 alone, and of coin 1 alone, derived under classic Token always | all 13 fail, each at the test that holds its rule and at that coin's place: the delegate test or the close-authority test, at the venue's account for that coin; both frozen-destination tests, or both frozen-vault tests, or all four when the rule reads the other coin's accounts; the 3% test with the coin as token 0, or as token 1, alone; the Token-2022 test for that place alone; with a destination derived under classic Token, the Token-2022 and 3% tests for that place. The real code, built the same way, passes 21 of 21 again |
| after the read of 2026-11-21: the sweep file against 6 more copies, each built on its own: the new error placed before 6018, so it takes 6018 and the two before it move to 6019 and 6020; a wrapped-SOL destination let through the 6020 check, on coin 0 alone, and on coin 1 alone; a Token-2022 destination let through it, on coin 0 alone, and on coin 1 alone; a destination with both a delegate and a close authority let through | all 6 fail: the renumbered copy at the 6018, 6019 and 6020 tests, 8 in all, each on the refusal's number; each let-through copy at the three 6020 tests, at the venue's account of that kind and place; the both-at-once copy at that test alone. The file before the read passes all 21 on the renumbered copy, the two coin-0 copies and the both-at-once copy |
| 2026-11-20: the sweep file against 29 copies, each with one check broken and built on its own: each destination's address check and still-owns check per coin; the vault-authority check; each owner's share paid to the other, read from the other's counts or zeroing them; the 6019 rule removed, or put on the island too; the transfer-fee rule removed, its count zeroed anyway, or every Token-2022 coin left; the tier and each vault binding removed; the token program's choice made classic or Token-2022 always, for the destinations and for the transfers; four ways of mislogging the event; one count left unzeroed; the amounts crossed | 27 fail at least one test. The two that do not (the vault-authority check made vacuous on one coin alone) change nothing: the address and owner checks make both destinations the same owner's, so the other coin's check refuses the same tiers; made vacuous on both, it fails |
| 2026-11-20: the first commit's build, without the transfer-fee rule | its 12 tests pass |
| 2026-11-20: the daily job against that day's build, two pools with real trades, one holding a coin that keeps 3% of every transfer | run 1 swept the venue's share into the admin's own accounts, which it opened, and left the island's waiting (its accounts missing, not opened by the job); after the island opened its own, run 2 swept the island's share only; the 3% coin's pool was left untouched; the job's payer signed two transactions in all |
| 2026-11-20: the same job against a build with no sweep, as mainnet's program is today | nothing sent, the case named, the run green; the payer's balance unchanged |
| `provenance.mjs cp-swap` after the re-pin (`upstream/cp-swap.diff` regenerated), `key-guard.mjs` as CI calls it, `provenance.mjs --pr-files` | 37 files compared, 12 patched; no outside key; the re-pin rule holds |
| the mainnet binary, `cargo build-sbf -- --locked` with CI's Solana 2.3.0, built twice from a git archive of the commit, each time in a fresh target folder | 747,272 bytes, sha256 `3f36e8adb9f541701f8b82df73ff07b76824fe3941381f7d95abdb9563dc7c48`, byte for byte both times. Mainnet's program has 725,176 bytes of room (read 2026-11-20), so the upgrade first grows it by 22,096 bytes, about 112,247,680 lamports of rent at 5,080 a byte. The 2026-11-20 source built the same way gives `c6f4b43c…` (746,280 bytes), CI's hash for it; trunk's first form gave `987bdb2e…` on 2026-11-20, byte for byte as CI. The launcher's build does not move (`028701a0…`). The IDL (`anchor idl build -p raydium_cp_swap`, no features) is 88,057 bytes, sha256 `ccfc583a…`: the 2026-11-20 one (`d8a3d840…`) plus error 6020 and three reworded comments |

---

### The price record is fed from what the last swap left (2026-11-24)

**What it means.** Every swap adds "a price, times the seconds since the record was last
written" to the pool's price record (`states/oracle.rs`), the running total a time-weighted
average is read from. Upstream reads that price from the vaults' balances as the swap finds
them. Coins sent straight into a vault (a plain transfer, no swap) change the balances without
the record being written, so the next swap booked the gifted price for the whole quiet stretch
before it. Anyone could set the pool's average for that stretch in one transaction, at the cost
of the gift, which goes to the pool's liquidity providers; for whoever holds most of a pool's
liquidity that cost is close to nothing. Found by the in-house audit of the VWAP order program
on 2026-11-24, the first thing here to read that average.

**The owner's ruling, 2026-11-24:** fix it in the pool program, in the same upgrade as the fee
sweep.

**The rule now** (Uniswap V2's: its record is fed from the reserves it stored, never from
balances). Each swap leaves the two balances it ended with, less the fees owed, in the pool's
account, and the next swap books THAT price for the time between them. Coins sent to a vault
count from the next swap on, never before it.

| What | Where |
|---|---|
| `recorded_price_x32` (the price the last swap left; none for a pool that has not swapped since this build, which then uses the balances, as upstream) and `record_balances_after_swap` | `states/pool.rs` |
| The two words are `padding[0]` and `padding[1]` of `PoolState`. The field keeps its name and size, so no account layout and no IDL line moves, and an account written before this build reads 0, 0 there | `states/pool.rs` |
| Both swap instructions read the recorded price for the record, and write the balances they leave | `instructions/swap_base_input.rs`, `instructions/swap_base_output.rs` |

Nothing else moves: the swap's own arithmetic, its fees and its shares still read the balances,
as upstream. A deposit or a withdrawal moves both balances in proportion and writes nothing, so
the recorded price stays the pool's price. Collecting fees moves coins that were never in it.

**How money moves.** It does not: no fee, no share and no receiver changes. A swap costs a few
hundred compute units more.

**What it is NOT.** It does not stop a price moved by real swaps and held there: that costs the
pool fee both ways and stands against whoever trades it back, as before.

**How it was proved, 2026-11-24** (Solana 2.3.0, Anchor 0.32.1).

| run | result |
|---|---|
| unit tests (`cargo test --lib`): one on the two functions in `states/pool.rs` (nothing on record for a fresh pool; the recorded price is the balances less the fees owed, either direction; a later gift is not in it; only two words are used) | 50 of 50 with the 49 before |
| the VWAP order program's suite and its rehearsal on the real BAYLA/SOL pool's accounts (draft #1302, LiteSVM), beside this build | 21 of 21, as beside mainnet's build and trunk's |
| the audit's proof beside this build: 30% of the pool's depth sent to a vault, then a slice in the same transaction | refused by the average (it got 190,022,844 where the average asked 245,000,004); beside mainnet's build the same slice went through |
| `tests/cp-swap-price-record.test.ts` on a local validator (CI's migration-rehearsal job) | see the pull request |
| `node solana/guards/provenance.mjs cp-swap` after the re-pin | upstream plus the reviewed patch: 37 files compared, 13 patched (`states/pool.rs` joins the list) |

**What it costs the upgrade waiting for the vault.** This changes the program's bytes, so the
build named above for the one swap-pool upgrade (`3f36e8ad…`, 747,272 bytes) is no longer the
one to deploy once this is merged: built on the operator's machine this source is 749,000 bytes
(`4082fcfb…`; CI's deploy artifact is the one that counts). The upgrade pack, its "grow the
program first" step and its rehearsal must be made again from the new build before any sitting.

### The fair price rule (2026-12-16; off on every tier)

**What it means.** Step 2 of `FAIR-PRICE-PLAN.md`. When an outside pool's price moves, ours lags
until someone trades it back, and the first bot to arrive takes the gap from our liquidity
providers. With the rule on, a pool names an outside pool of the same two coins as its price
reference, and no swap is paid a better price than the reference's at that moment: what the
curve would have paid over that stays in the pool. The swap still happens at once, at the
reference's price, so an aggregator's route is never closed for being late; the gap goes to the
liquidity providers instead of the bot. A second rule caps the flow through the pool in each
window of a few slots at what faking the reference's price would cost (its fee times its depth),
so a moved reference cannot drain the pool either.

**The owner's ruling** is still to come: the rule ships off on every tier and on every pool, and
the swap is upstream's to the unit until the admin turns it on (`update_amm_config` params 10-13)
and names a pool's reference (`set_price_reference`). The limit refuses a swap that would take a
window's flow past it (BAYLA/SOL at factor 1: about 0.75 SOL each 4 slots); whether that is
acceptable beside "aggregators must route" is the owner's call.

| What | Where |
|---|---|
| The rule: the reference's price from its own accounts (PumpSwap with its quote adjustment, Raydium AMM v4 less the profit it owes), the cap on a swap, the window and its limit | `states/fair_price.rs` |
| The tier's setting, in `AmmConfig.padding` words 0-3: mode (0 off, 1 on for all but the keeper, 2 on for all), band and the limit's factor (millionths), window (4 to 148 slots, whole 4-slot leader groups, aligned to slot 0) | `states/fair_price.rs`, `instructions/admin/update_config.rs` |
| A pool's reference, in `PoolState.padding` words 2-18: venue, the reference pool and its two vaults, the outside fee, the depth ceiling, the window's start and flow | `states/fair_price.rs`, `instructions/admin/set_price_reference.rs` (admin only) |
| Both swaps apply it after the curve has run: the exact-input swap pays out at most the reference's price, the exact-output swap takes in at least it; the reference's three accounts come first in the swap's remaining accounts | `instructions/swap_base_input.rs`, `instructions/swap_base_output.rs` |
| Three errors after the last one: 6021 `FairPriceReferenceMissing`, 6022 `FairPriceReferenceUnreadable`, 6023 `FairPriceLimit` | `error.rs` |

Two venues can be a reference: PumpSwap (1) and Raydium AMM v4 (2). Raydium CPMM was venue 3 in
the first draft and is not one: its program id is a key the pinned Raydium repositories hard-code,
which `solana/guards/key-guard.mjs` refuses (the owner's ruling of 2026-10-13), and no pool of
ours has its deepest outside pool there. The rule never builds a key from bytes either (the
guard refuses code that does): a reference's keys stay as the pool's four words each, and the
rule only asks whether an account, or a venue pool's field, is that key. PumpSwap's and AMM v4's
program ids are on `solana/guards/allowed-keys.json` as what they are here: read-only owner
checks, never called, never paid.

No account grows and no IDL account moves: both settings live in padding the program already
had. The curve and fee arithmetic is not touched; the rule lowers what the curve pays out (or
raises what it takes in) after it has run, so fees are charged as before on the swap's own amounts.

**How money moves.** What a swap would have been paid over the reference's price stays in the
pool's reserves: the liquidity providers' share. No fee, no share and no receiver changes.

**What it costs.** Measured on mainnet's runtime with the real BAYLA/SOL and BIG BRAIN/SOL
accounts: about 2,200 compute units at a fair price, 3,150 to 3,200 on a stale pool, 4,300
through a program; 13-16 with the rule off and 28-31 for the free keeper.

**What it is NOT.** It does not judge the reference: a pool follows whatever outside pool the
admin names, so the reference must be the coin's deepest outside pool. Its known limits (the
independent review of 2026-12-16):

- **It can halt a pool.** If the reference cannot be read (emptied on one side, closed, or its
  account resized by its own program) every swap but the keeper's is refused, and as the
  reference's liquidity leaves, the limit falls with it. Only the admin clears a reference, so
  this waits on a vault proposal. Nothing switches the rule off on its own, by design: a switch a
  swap could trip would be tripped inside an attacker's bundle.
- **One fake, one window per leader group.** Windows are whole 4-slot groups, so a producer's
  group never straddles two; a producer given consecutive groups can hold a fake through each of
  them. A fake held across several windows by someone who gets the outside pool's fees back
  (PumpSwap's coin creator) can pay at 10% stale on a thin pool; the report has the table.
- **One reference, one pool.** Each pool counts its own window. Two pools naming the same outside
  pool would let one fake through twice: name a reference for one pool only, or split the ceiling.
- **A window can be used up on purpose.** Flow counts both ways, so a round trip of half the limit
  each way fills a window, for about the pool fee on the limit (paid to its liquidity providers).
  The limit is the one place the rule refuses an instant swap.
- **The safety settings are the admin's word.** The outside fee must not exceed what a faker
  really pays there, and the depth ceiling must not exceed the reference's lasting depth; the
  program checks only their ranges.

**How it was proved, 2026-12-16** (Solana 2.3.0, Anchor 0.32.1, SBPF v3, platform-tools v1.54).

| run | result |
|---|---|
| unit tests (`cargo test --lib`) | 74 of 74 |
| cargo-mutants over `states/fair_price.rs` and `admin/set_price_reference.rs` | 192 mutants: every one that can change behaviour is caught (5 left cannot). Again after the key guard change, over the code it touched: 41 mutants, 34 caught by the unit tests, the admin handler's 2 by the chain tests, 5 do not build |
| `fair-price-sim` (LiteSVM, Agave 4.1, the real pools' accounts): rule off = trunk to the byte, keeper and pools with no reference as today, an aggregator's route at a fair price untouched, a stale pool capped, the limit, a wrong reference, admin only, compute units | 9 of 9 |
| the Jupiter SDK's quote with the rule on, against the build | 72 swaps paid to the unit; refusals identical |
| the attacker rehearsal against the real PumpSwap and AMM v4 programs | every one-window play loses with the rule on |
| `node solana/guards/key-guard.mjs`, as CI runs it | 25 keys in our copies, 25 allowed, none of upstream's 39 |
| `node solana/guards/provenance.mjs cp-swap` after the re-pin | upstream plus the reviewed patch: 37 files compared, 15 patched (`admin/mod.rs` and `states/mod.rs` join the list), 2 ours only (`states/fair_price.rs`, `admin/set_price_reference.rs`) |

**What it costs the upgrade waiting for the vault.** This changes the program's bytes: built on
the operator's machine this source is 697,080 bytes (`d2db96b5…`), where trunk without it is
652,736 (`7c4616cf…`). The upgrade pack, its "grow the program first" step and its rehearsal must
be made again from the new build before any sitting.

## How Tegridy earns (no code change for the fee recipient)

The per-swap **protocol fee is config-driven**, not hardcoded:
- Fee **math**: `curve/fees.rs` — `protocol_fee = floor_div(amount, protocol_fee_rate, 1_000_000)` (audited upstream, untouched).
- Fee **rate**: `amm_config.protocol_fee_rate`, set at `create_config` and changeable by the admin (`update_config` param 1); since 2026-11-03, in source, held within the 20% ceiling.
- Fee **recipient**: `collect_protocol_fee` requires `owner == amm_config.protocol_owner`;
  since 2026-11-15, in source, anyone may also sweep it to that owner's own token accounts
  while that owner is the admin (`sweep_fees`, above).

So Tegridy earns by creating an `AmmConfig` with a chosen **`protocol_fee_rate`** (via
`create_config`, admin-only). Note: `create_config` sets **`protocol_owner = fund_owner = the
admin caller`** (the `admin::ID` key) — there is no treasury parameter; to hand collection authority to
a *distinct* treasury, call `update_config` (param 3 / 4) afterward (param 4 only once, while
the admin still holds it, since 2026-11-03 in source). Either way, **every swap on
every pool using that config** (its keeper's apart, since 2026-11-11) accrues a protocol cut (per `protocol_fee_rate`) the treasury
receives at collection time — regardless of who provides the liquidity. That is the venue
economics the operator wanted. `protocol_fee_rate` is a fraction of the trade fee out of
1_000_000 (e.g. 120000 = 12% of the trade fee), bounded by `protocol_fee_rate + fund_fee_rate ≤
200_000` since 2026-11-03 (in source; on chain from a later upgrade built from this source,
not #31's redo; it was `≤ 1_000_000`).
(`fund_fee` → `fund_owner`, disabled-by-default `creator_fee` = separate levers.)

---

## Operator checklist — before MAINNET (each step is yours; keys never touch the assistant)

> **2026-10-06: this list is history, not a to-do.** It was written for the restart, and the
> program has been live on mainnet since 2026-09-29 with funded pools. The boxes below were
> not kept up after that: the deploy (step 6) and the fee config (step 7) happened, the audit
> (step 5) did not, and Jupiter (step 8) still does not send trades here. Read on chain
> 2026-10-06: the upgrade authority is the Squads vault PDA. `MAINNET_RUNBOOK.md` and
> `frontend/scripts/addresses.json` are the current record.

1. ✅ (2026-09-25) **Dedicated mainnet program keypair** generated → `EKS4C6x…` is in the non-devnet `declare_id!`. The keypair is held outside the repo; it is never committed.
2. ✅ (2026-09-25) `admin::ID` (mainnet) → the Squads **vault PDA** `GRMtSx…`: system-owned, signs through Squads, pays from its own lamports — **fund it before `create_amm_config`**. **NOT the Squads multisig account.** This step used to say "your Squads multisig", and following it is what bricked graduation on the 2026-08-08 deploy: `CreateAmmConfig` has `payer = owner`, the multisig account is a program-owned Squads account that the System Program cannot debit and that does not itself sign (a Squads v4 transaction signs as its *vault* PDA, which is a different address again), so `create_amm_config` became uncallable with no upgrade path — and closing the program was the only way out. Whatever you choose here must be provably able to sign *and* hold SOL **before** the build, because this constant is baked into the binary. See `docs/SOLANA_PROGRAM_FINDINGS_2026_08_15.md` and the `squads-vault` correction in `frontend/scripts/addresses.json`.
3. ✅ `create_pool_fee_reveiver::ID` (mainnet) → your treasury's **WSOL token account** (`2sa31zce…`, the vault's WSOL ATA), not the treasury wallet — the create path reads it as a token account.
4. Build for mainnet (`anchor build` / `cargo build-sbf`, no `devnet` feature) + **verifiable build** so anyone can confirm on-chain bytecode == this source.
5. **Professional audit of the diff** (see below) — do not deploy fund-holding code before this.
6. Deploy; set the **program upgrade authority** to the Squads **vault PDA** `GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd` (or burn it) — **never the multisig account `EVGSnRZ…`**. Squads v4 signs as the vault; nothing can sign as the multisig account, so an upgrade authority set there can never upgrade again, a burn nobody chose. Same rule, same reason, for tegridy-launch's upgrade authority and its `GlobalConfig.authority` (MAINNET_RUNBOOK §0, "Which Squads address").
7. `create_config` with `protocol_fee_rate = <chosen>` (protocol_owner defaults to the admin caller — `update_config` param 3/4 to repoint to a distinct treasury); the `create_pool_fee` receiver must be the treasury's **WSOL ATA**; seed a pool with treasury capital.
7b. Create cp-swap's `Permission` account for tegridy-launch's migration authority `["migauth"]` (`create_permission_pda`, admin-only). Without it every graduation fails `MigrationPermissionMissing` (6021). MAINNET_RUNBOOK §5c.
8. **Submit to Jupiter's DEX integration** so retail routes to it (until then it's invisible — we drive volume via our own swap UI, which prefers our pools).

---

## Threat model

**Inherited (audited upstream, unchanged):** constant-product invariant, swap/deposit/withdraw
math, checked arithmetic, oracle, fee calc. Risk here ≈ the risk Raydium CPMM already carries in
production. We do not modify it.

**New surface introduced by the fork (the whole audit focus):**
- **`admin::ID`** — `create_config` / `update_config` / `update_pool_status` AND a fallback collector on `collect_protocol_fee` / `collect_fund_fee` (can sweep accrued protocol+fund fees to any recipient but, since 2026-11-15 in source, an account the pool program's vault authority owns; since 2026-11-03, in source, `collect_protocol_fee` only, every fee rate it sets is held under the ceilings of "The fee rules and the coin check", and it hands a tier's fund fee over only once) — a **fund-touching** key, not config-only. Compromise ⇒ hostile configs, paused pools, swept fees. It also reaches **graduated launches**: it can freeze any pool's swaps (`update_pool_status`), burned-LP pools included; close the migration `Permission` account (`close_permission_pda`), which blocks every graduation; turn pool creation off (`update_config` param 6, `disable_create_pool`), which also blocks every graduation until it is set back; raise `create_pool_fee` (`update_config` param 5; at most 1 SOL since 2026-11-15, in source) above `migration_reserve − 42,156,720`, which bricks every pending curve's graduation at once; and change the trade and creator fee rates (`update_config` params 0 and 7) of every pool on the config, graduated burned-LP pools included, since swaps read them live. **Mitigation:** an explicit owner decision on who holds it (MAINNET_RUNBOOK §5, "OWNER DECISION") — ruled 2026-09-25: the Squads vault PDA `GRMtSx…` (2-of-2), so every admin action is a two-signer proposal. It must be an account that can sign AND pay, so never the multisig account. Moving it is a program upgrade.
- **Program upgrade authority** — whoever holds it can replace the program bytecode (drain-class). **Mitigation:** the Squads vault PDA (not the multisig account) or a burned upgrade authority; verifiable build so the deployed bytes are provably this source.
- **Config misconfiguration** — wrong rates at `create_config`. The enforced bound is `protocol_fee_rate + fund_fee_rate ≤ 1_000_000` (NOT ≤ trade_fee_rate); the `create_pool_fee` receiver MUST be a WSOL token account or every pool creation reverts. **Mitigation:** the create_config step is scripted + reviewed in Phase 2.
- **`create_lp_metadata`** (added 2026-10-06; in the binary on mainnet since the re-upgrade of `MAINNET_RUNBOOK.md` section 4b, and from the first upgrade until the roll-back of 2026-10-24). Anyone may call it, and it signs a Metaplex call as `AUTH_SEED`, the address that owns every pool vault. The caller picks the record slot and the program does not check it. Why the vaults are still out of reach, and what is left exposed, is in "The one thing a reviewer must hold it to" above. Its editor role outlives `admin::ID`, and any pool anyone opens can take the house name: both are in that section too.
- **`create_pool_fee_reveiver`** — only receives the flat creation fee; low impact.
- **`create_support_mint_associated_owner`** — alt authority for the niche Token-2022
  support-mint allowlist. Now the same Squads vault PDA as `admin::ID` (upstream it was a
  Raydium key — that residual external authority is removed; before 2026-09-25 it was the
  unsignable multisig account, which made the fallback dead). Add-only allowlist, no fund
  path; low impact.

Since 2026-11-03, in source (on chain from a later upgrade built from this source): the config bound above is
`protocol_fee_rate + fund_fee_rate ≤ 200_000`, and a tier's trade and creator fees together
are at most 40,000 and its trade fee more than 0; a support-mint record no longer lets a coin
past the Token-2022 check, so the allowlist decides nothing. Every pool opening and every
graduation reads the vault's wrapped-SOL account `2sa31zce…` as a token account, even on a tier
with no opening fee: closing it (unwrapping that SOL) stops both until it is re-created, which
any wallet can do, since it is the vault's associated token account. Never close it. A fund
owner handed to the wrong address (a typo, an address nobody holds the key to, a key the island
later loses) stays there until a program upgrade (`update_config.rs`): read the target back,
and have the island prove it signs from it, before the proposal.

**Non-code (operational) risks:** capital as LP bears impermanent loss; revenue depends on real
volume; Jupiter de-routes under-funded pools (30-min liquidity recheck) — keep pools funded.

---

## Audit

Scope is small and mostly mechanical: **"confirm the only delta from audited upstream
`raydium-cp-swap` is the four identity/authority constants (program id, `admin`, fee receiver,
support-mint owner) + program name and on-chain security text + the one added instruction `create_lp_metadata`
+ the launch-tier gate + the fee rules and the coin check of 2026-11-03; that the
mainnet authorities are the Squads vault PDA and its WSOL ATA; and that `create_lp_metadata`
can do nothing but create the name record of a real pool's lp mint (it signs a Metaplex call
with the address that also owns every vault)."** Recommended Solana firms: OtterSec, Neodyme,
Sec3, Zellic. This diff-audit should be fast and inexpensive relative to a from-scratch AMM
audit, which is the entire point of changing as little as possible. It is no longer a
constants-only diff: the added instruction is about 150 lines and needs a real read.

---

## Layout
```
programs/cp-swap/src/
  lib.rs            ← 3 of the 4 authority constants (+ fork header) and the one added
                      instruction, create_lp_metadata (accounts, handler, two helpers)
  instructions/admin/create_support_mint_associated.rs  ← 4th authority constant
  instructions/admin/collect_fund_fee.rs, update_config.rs  ← fee rules (2026-11-03)
  instructions/initialize.rs  ← the launch-tier gate (2026-10-19)
  utils/token.rs    ← the coin check: MINT_WHITELIST deleted, support-mint record ignored
  curve/fees.rs     ← fee math (untouched, audited upstream)
  states/config.rs  ← AmmConfig (untouched) + the two fee ceilings (2026-11-03)
  instructions/     ← swap / deposit / withdraw / admin (otherwise untouched)
keys/               ← devnet keypairs (gitignored); the admin one is also a mainnet wallet
```
