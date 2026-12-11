// Polyfill MUST load before any @solana/* import — same rule as SolanaProviders.
import '../lib/solanaPolyfill';
// The public reward funds (owner decisions 2026-12-09): two addresses anyone can send any
// Solana coin to, paid out monthly to stakers and LPs by the rules in lib/rewardFunds, and the
// wallet's own claims. Every balance is read from the chain as the page opens; a read that
// fails says so, never 0.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Connection, PublicKey } from '@solana/web3.js';
import type { SignerWalletAdapter } from '@solana/wallet-adapter-base';
import { useWallet } from '@solana/wallet-adapter-react';
import { SolanaProviders } from '../components/solana/SolanaProviders';
import { useSolanaConnect } from '../components/solana/useSolanaConnect';
import { CopyButton } from '../components/ui/CopyButton';
import { FinePrint } from '../components/ui/FinePrint';
import { usePageTitle } from '../hooks/usePageTitle';
import { solanaRpcEndpoint } from '../lib/solana';
import { sendOneWrite } from '../lib/solana/walletWrite';
import { FUNDS, LADDER_POOLS, NATIVE_MINT, RULES, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT, USDT_MINT } from '../lib/rewardFunds/constants.js';
import { classicAta } from '../lib/rewardFunds/jito.js';
import {
  claimIxs,
  claimStates,
  findClaims,
  monthWords,
  readManifest,
  readPeriods,
  type ClaimState,
  type FoundClaim,
  type FundId,
  type Manifest,
} from '../lib/rewardFunds/claims';

const CARD = { background: 'rgba(4,9,18,0.72)', border: '1px solid var(--color-purple-25)' } as const;

/** Tickers by mint, for the coins this venue knows. Any other coin is named by its address only. */
const KNOWN: Record<string, string> = {
  [NATIVE_MINT]: 'SOL',
  [USDC_MINT]: 'USDC',
  [USDT_MINT]: 'USDT',
  ...Object.fromEntries(LADDER_POOLS.map((l) => [l.mint, l.symbol])),
};
const tickerOf = (mint: string) => KNOWN[mint] ?? 'Unlisted coin';

const FUND_WORDS: Record<FundId, { title: string; who: string; rule: string }> = {
  stakers: {
    title: 'Staker fund',
    who: 'Paid to people who stake in our staking pools.',
    rule: 'A coin with its own staking pool goes to that pool’s stakers; any other coin goes to BAYLA stakers. Your share is your boosted stake × the hours it was staked.',
  },
  lps: {
    title: 'LP fund',
    who: 'Paid every second to LPs in our range pools.',
    rule: 'The team picks a range pool, a coin and the dates. The pool then drips that coin every second to positions whose range covers the price, shared by their liquidity, and Collect pays it. Nothing to claim here.',
  },
};

function amountWords(raw: bigint, decimals: number): string {
  const s = raw.toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, s.length - decimals) || '0';
  const frac = decimals ? s.slice(s.length - decimals).replace(/0+$/, '').slice(0, 6) : '';
  return `${BigInt(whole).toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
}

interface Coin {
  mint: string;
  raw: bigint;
  decimals: number;
  token2022: boolean;
}

/** What one fund holds: SOL (less the rent it must keep) and every token account, by mint. */
async function readFundCoins(conn: Connection, address: string): Promise<Coin[]> {
  const owner = new PublicKey(address);
  const coins = new Map<string, Coin>();
  const lamports = BigInt(await conn.getBalance(owner, 'confirmed'));
  if (lamports > RULES.solReserveLamports) coins.set(NATIVE_MINT, { mint: NATIVE_MINT, raw: lamports - RULES.solReserveLamports, decimals: 9, token2022: false });
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const res = await conn.getParsedTokenAccountsByOwner(owner, { programId: new PublicKey(programId) }, 'confirmed');
    for (const a of res.value) {
      const info = (a.account.data as { parsed?: { info?: { mint: string; tokenAmount: { amount: string; decimals: number } } } }).parsed?.info;
      if (!info) continue;
      const raw = BigInt(info.tokenAmount.amount);
      if (raw === 0n) continue;
      const c = coins.get(info.mint) ?? { mint: info.mint, raw: 0n, decimals: info.tokenAmount.decimals, token2022: programId === TOKEN_2022_PROGRAM };
      c.raw += raw;
      coins.set(info.mint, c);
    }
  }
  return [...coins.values()].sort((a, b) => (KNOWN[a.mint] ? 0 : 1) - (KNOWN[b.mint] ? 0 : 1));
}

function FundCard({ fund, conn }: { fund: FundId; conn: Connection }) {
  const words = FUND_WORDS[fund];
  const address = FUNDS[fund].address;
  const [coins, setCoins] = useState<Coin[] | null | 'unread'>(null);
  useEffect(() => {
    let live = true;
    readFundCoins(conn, address).then(
      (c) => live && setCoins(c),
      () => live && setCoins('unread'),
    );
    return () => {
      live = false;
    };
  }, [conn, address]);
  return (
    <section className="rounded-2xl p-4 md:p-5" style={CARD} data-testid={`reward-fund-${fund}`}>
      <h2 className="text-text-primary font-semibold text-[16px] mb-1">{words.title}</h2>
      <p className="text-white/75 text-[13px] mb-3">{words.who}</p>
      <div className="rounded-xl bg-black/30 p-3 mb-2">
        <div className="text-[11px] uppercase tracking-wide text-white/55 mb-1">Send any Solana coin to</div>
        <div className="font-mono text-[13px] text-white break-all select-all" data-testid={`reward-fund-${fund}-address`}>
          {address}
        </div>
        <CopyButton text={address} copiedWord="Copied" className="mt-2 btn-secondary px-3 py-1.5 text-[12px]" aria-label={`Copy the ${words.title} address`}>
          Copy address
        </CopyButton>
      </div>
      <p className="text-amber-200/90 text-[12px] mb-3">Copy this address only from this page. Check every character before you send.</p>
      <p className="text-white/80 text-[13px] mb-3">{words.rule}</p>
      <h3 className="text-white/70 text-[12px] font-semibold mb-1">In the fund now</h3>
      {coins === null && <p className="text-white/55 text-[12px]">Reading the chain…</p>}
      {coins === 'unread' && <p className="text-white/70 text-[12px]">The balances could not be read just now.</p>}
      {Array.isArray(coins) && coins.length === 0 && <p className="text-white/70 text-[12px]">Nothing yet.</p>}
      {Array.isArray(coins) && coins.length > 0 && (
        <ul className="space-y-1.5">
          {coins.map((c) => (
            <li key={c.mint} className="text-[12px]">
              <span className="text-white">
                {amountWords(c.raw, c.decimals)} {tickerOf(c.mint)}
              </span>
              <span className="block font-mono text-[11px] text-white/50 break-all">{c.mint}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const STATE_WORDS: Record<Exclude<ClaimState, 'ready'>, string> = {
  claimed: 'Claimed',
  waiting: 'Not funded yet: the multisig’s 48 h wait is still running. Check back soon.',
  expired: 'Unclaimed for six months, so it went back to the fund.',
  unread: 'Could not be checked just now.',
};

/** The months' lists as read from the site: null while reading, 'unread' when the index failed. */
type Lists = { periods: string[]; manifests: Manifest[]; missing: number } | null | 'unread';

function ClaimPanel({ conn, lists }: { conn: Connection; lists: Lists }) {
  const { publicKey, wallet, connected } = useWallet();
  const connect = useSolanaConnect();
  // Kept with the wallet they were read for: another wallet's claims are never shown as this one's.
  const [read, setRead] = useState<{ owner: string; claims: FoundClaim[]; unread: number; states: Map<string, ClaimState> } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const owner = publicKey?.toBase58() ?? null;
  const claims = read && read.owner === owner ? read.claims : null;
  const states = read && read.owner === owner ? read.states : new Map<string, ClaimState>();
  const manifests = lists && lists !== 'unread' ? lists.manifests : null;
  const periods = lists && lists !== 'unread' ? lists.periods : [];
  // Months or lists that failed to load: said out loud, never read as "nothing for this wallet".
  const unreadParts = (lists && lists !== 'unread' ? lists.missing : 0) + (read && read.owner === owner ? read.unread : 0);

  // Bumped after a claim, to read every claim's state again.
  const [readAgain, setReadAgain] = useState(0);

  useEffect(() => {
    if (!owner || !manifests) return;
    let live = true;
    (async () => {
      const { found, unread } = await findClaims(owner, manifests);
      const states = await claimStates(conn, owner, found);
      if (live) setRead({ owner, claims: found, unread, states });
    })();
    return () => {
      live = false;
    };
  }, [owner, manifests, conn, readAgain]);

  const claim = async (c: FoundClaim) => {
    const invoker = wallet?.adapter as SignerWalletAdapter | undefined;
    if (!invoker || !publicKey) return;
    setBusy(c.key);
    try {
      const had = c.mint === NATIVE_MINT ? !!(await conn.getAccountInfo(classicAta(publicKey, c.mint), 'confirmed')) : true;
      const end = await sendOneWrite(conn, invoker, publicKey, claimIxs(c, publicKey, had), {
        refused: () => 'This claim did not pass its test run, so your wallet was not asked. Nothing was sent.',
        timeoutMs: 60_000,
      });
      const note =
        end.kind === 'not-sent'
          ? end.reason
          : end.outcome === 'confirmed'
            ? `Claimed. Transaction ${end.signature}`
            : end.outcome === 'reverted'
              ? `This landed on chain and reverted. Nothing moved, apart from the network fee. Transaction ${end.signature}`
              : `Sent, but not confirmed within a minute, so it may still land. Check transaction ${end.signature} before trying again.`;
      setNotes((n) => ({ ...n, [c.key]: note }));
      setReadAgain((x) => x + 1);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rounded-2xl p-4 md:p-5" style={CARD} data-testid="reward-fund-claims">
      <h2 className="text-text-primary font-semibold text-[16px] mb-1">Your claims</h2>
      {lists === null && <p className="text-white/55 text-[12px]">Reading the lists…</p>}
      {lists === 'unread' && <p className="text-white/75 text-[13px]">The claim lists could not be read just now. Reload the page to try again.</p>}
      {lists && lists !== 'unread' && !periods.length && <p className="text-white/75 text-[13px]">No month has been paid out yet. The first lists go up early next month.</p>}
      {periods.length > 0 && !connected && (
        <button type="button" className="btn-primary px-4 py-2 text-[13px]" onClick={connect}>
          Connect a Solana wallet
        </button>
      )}
      {periods.length > 0 && connected && claims === null && <p className="text-white/55 text-[12px]">Looking through the lists…</p>}
      {periods.length > 0 && connected && claims?.length === 0 && !unreadParts && (
        <p className="text-white/75 text-[13px]">This wallet has nothing in the last {periods.length === 1 ? 'month' : `${periods.length} months`}’ lists.</p>
      )}
      {periods.length > 0 && connected && claims !== null && unreadParts > 0 && (
        <p className="text-white/75 text-[13px]">
          {unreadParts === 1 ? 'One list' : `${unreadParts} lists`} could not be read just now, so this wallet may have more to claim. Reload the page to try again.
        </p>
      )}
      {claims && claims.length > 0 && (
        <ul className="space-y-3">
          {claims.map((c) => {
            const state = states.get(c.key) ?? 'unread';
            return (
              <li key={c.key} className="rounded-xl bg-black/30 p-3">
                <div className="text-white text-[14px]">
                  {amountWords(c.amount, c.decimals)} {tickerOf(c.mint)}
                  <span className="text-white/60 text-[12px]"> · {monthWords(c.period)}, {FUND_WORDS[c.fund].title}</span>
                </div>
                <div className="font-mono text-[11px] text-white/50 break-all">{c.mint}</div>
                {state === 'ready' ? (
                  <button type="button" className="btn-primary mt-2 px-4 py-2 text-[13px]" disabled={busy !== null} onClick={() => void claim(c)}>
                    {busy === c.key ? 'Claiming…' : 'Claim'}
                  </button>
                ) : (
                  <p className="mt-1 text-white/70 text-[12px]">{STATE_WORDS[state]}</p>
                )}
                {notes[c.key] && <p className="mt-1 text-white/80 text-[12px] [overflow-wrap:anywhere]">{notes[c.key]}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Inner() {
  const conn = useMemo(() => new Connection(solanaRpcEndpoint(), 'confirmed'), []);
  const [lists, setLists] = useState<Lists>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const p = await readPeriods();
      if (!p) {
        if (live) setLists('unread');
        return;
      }
      const read = await Promise.all(p.map((x) => readManifest(x).catch(() => null)));
      const manifests = read.filter((x): x is Manifest => !!x);
      if (live) setLists({ periods: p, manifests, missing: read.length - manifests.length });
    })();
    return () => {
      live = false;
    };
  }, []);
  const last = lists && lists !== 'unread' ? lists.manifests.find((m) => m.paidOut) : undefined;
  return (
    <div className="mx-auto max-w-5xl px-4 py-6 md:py-10">
      <h1 className="heading-luxury text-2xl md:text-4xl text-text-primary tracking-tight mb-2">Reward funds</h1>
      <p className="text-white/80 text-[14px] mb-1">Anyone can add any Solana coin. Each month it is paid out to stakers and LPs, in the coin that was given.</p>
      <p className="text-white/70 text-[13px] mb-5">
        The venue takes no cut. Stakers are paid monthly{last ? `, last for ${monthWords(last.period)}` : ', starting next month'}; LPs every second.{' '}
        <Link to="/earn" className="underline text-sky-300/90 hover:text-sky-200">
          Stake
        </Link>{' '}
        or{' '}
        <Link to="/range-pools" className="underline text-sky-300/90 hover:text-sky-200">
          add liquidity to a range pool
        </Link>{' '}
        to earn a share.
      </p>
      <div className="grid gap-4 md:grid-cols-2 mb-4">
        <FundCard fund="stakers" conn={conn} />
        <FundCard fund="lps" conn={conn} />
      </div>
      <ClaimPanel conn={conn} lists={lists} />
      <FinePrint summary="How payouts work" className="mt-4" testId="reward-funds-fine-print">
        <p>Both funds are vaults of the team’s Squads multisig: two signers, and every payout waits 48 hours before it can run. Nobody holds a key to either address.</p>
        <p>Staker fund: who stakes what is recorded every hour, so a stake made just before the month ends earns only those hours. Anyone can read the records and redo the split.</p>
        <p>Its claims are paid by Jito’s merkle distributor, the program that paid the JTO airdrop. It can no longer be changed by anyone.</p>
        <p>
          BAYLA given to the staker fund goes into the BAYLA staking pool’s own rewards instead of a list. Any other coin of the newer token standard (Token-2022) waits in the staker fund
          for now: the claim program pays out only coins of the older standard.
        </p>
        <p data-testid="reward-funds-lp-rounds">
          LP fund: each reward is one proposal from the fund itself. It pays the whole round into the range pool up front, and the range program drips it every second from the start to the
          end. A round runs 7 to 90 days and can be extended; a pool can run up to 3 coins. While no position’s range covers the price, nothing drips, and that part comes back to the fund
          after the round. A coin that takes a fee on every transfer stays in the fund, since the range program would pay it out short.
        </p>
        <p>In the staker fund, a share worth under ${RULES.minPayoutUsd} waits for the next month and is added to it. A coin worth under ${RULES.minListUsd} in all, or with no market price, waits too.</p>
        <p>Claiming costs about 0.0014 SOL for the claim record, plus about 0.002 SOL the first time your wallet holds that coin. Anything left unclaimed for six months goes back to its fund for a later month.</p>
      </FinePrint>
    </div>
  );
}

export default function RewardFundsPage() {
  usePageTitle('Reward funds', 'Two public funds anyone can add any Solana coin to: paid out monthly to stakers, and every second to range-pool LPs.');
  return (
    <SolanaProviders>
      <Inner />
    </SolanaProviders>
  );
}
