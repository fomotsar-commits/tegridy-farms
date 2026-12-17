// Polyfill MUST load before any @solana/* import, the same rule as SolanaProviders.
import '../../../lib/solanaPolyfill';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useWallet } from '@solana/wallet-adapter-react';
import { SolanaProviders } from '../SolanaProviders';
import { SheetBodyOutlet } from '../../sheet/SheetOutlet';
import type { FeeTierRead } from '../../../lib/solana/lp/poolFinder';
import { lpWriteMode, type LpWriteMode } from '../../../lib/launcher/solana/lpWriteFlag';
import { isLpKind } from '../../../lib/launcher/solana/write/lpKinds';
import { Card, Row } from '../curve/ui';
import { CardArt } from '../../ui/CardArt';
import { Tell } from '../../ui/Tell';
import { FinePrint } from '../../ui/FinePrint';
import { PendingTradeCard } from '../curve/PendingTradeCard';
import type { GateRpc, LpKind, LpWriteApi } from '../curve/ports';
import { PoolFinder, type PoolFinderHandle } from './PoolFinder';
import { parseMintInput } from '../../../lib/solana/lp/mintInput';
import { pricedInCoin } from '../../../lib/solana/lp/pricedIn';
import { SOL_MINT } from '../../../lib/solana';
import { YourPositions } from './YourPositions';
import { VenuePoolList } from './VenuePoolList';
import { EveryPosition } from './EveryPosition';
import { Rates, Routes } from './RatesAndRoutes';
import { LpGateBanner } from './LpGateBanner';
import { RISK_SHORT } from './LpDisclosures';
import { LpWritesProvider, useLpWrites } from './useLpWrites';
import { browserLpReaders, type LpReaders } from './readers';
import type { LpDoorAnchor } from './lpDoor';
import { useSheet } from '../../sheet/sheetContext';
import { SHEET_PRESS, sheetHref, sheetRoom } from '../../../lib/sheet';
import { bringIntoView } from '../../../lib/bringIntoView';

/**
 * The Solana LP section on /pools (owner, 2026-10-14:
 * "the actions people need to take spotlighted and their positions and the rates and
 * routes getting the attention"): the earn line, the three actions
 * (the finder), the wallet's positions, every pool, the rates read from the chain, where a swap goes,
 * and the full notice last. Adding, removing and opening pools follow LP's own switch (lpWriteFlag.ts):
 * with it 'off' no write code is fetched and nothing here can sign; otherwise
 * LpWritesProvider loads it and offers.ts decides each button. `?mint=<address>` opens the
 * finder on a token; nothing else is ever read from the URL (no amount, side, percent,
 * slippage or open panel). `door`: where the LP door is drawn, above the page's hero (lpDoor.ts).
 */
export default function SolanaLpSection({ readers: given, door }: { readers?: LpReaders; door?: LpDoorAnchor }) {
  const readers = useMemo(() => given ?? browserLpReaders(), [given]);
  if (!readers) return null;
  return (
    <SolanaProviders>
      <LpInner readers={readers} door={door} />
      {/* The sheet's form signs with this page's one connection (lib/sheetStore.ts). */}
      <SheetBodyOutlet />
    </SolanaProviders>
  );
}

/** For tests: LP's mode, the write-code loader and the gate's reads. A real page passes none of them. */
export interface LpWritesOverrides {
  mode?: LpWriteMode;
  load?: () => Promise<LpWriteApi>;
  gateRpc?: GateRpc;
}

/**
 * The home's LP card (owner, 2026-10-16): `pool`'s card alone, short, with its Add buttons.
 * No form opens by itself: an open form takes focus and the screen, and the home's first
 * screen is the heat reader's. It reads and writes nothing
 * in the address (the home is not the Pools tab), and keeps only the actions: the risk and
 * earn line, the pool and the notice. The
 * finder's controls, every pool, Open a pool, the rates and the routes stay on the tabs.
 */
export interface LpHome {
  mint: string;
  pool: string;
}

export function LpInner({ readers, writes, home, door, module = false }: {
  readers: LpReaders;
  writes?: LpWritesOverrides;
  home?: LpHome;
  door?: LpDoorAnchor;
  /** The sheet's "Every pool" (owner, 2026-11-11): the forms alone, the finder and your positions. The lists and
   *  the reading (All pools, Arbitrage, Every position, Rates, Swap routes, Before you provide liquidity) stay /pools'. */
  module?: boolean;
}) {
  // Fixed for the life of a build: a production build reads only the committed constant.
  const mode = writes?.mode ?? lpWriteMode();
  // Bumped when a liquidity flow goes back to idle after an outcome: the finder and the
  // positions read again, keeping what they show until the new answer arrives.
  const [reloadKey, setReloadKey] = useState(0);
  const finished = useCallback(() => setReloadKey((k) => k + 1), []);
  const body = <LpBody readers={readers} mode={mode} reloadKey={reloadKey} home={home} door={door} module={module} />;
  if (mode === 'off') return body;
  return (
    <LpWritesProvider readers={readers} mode={mode} load={writes?.load} gateRpc={writes?.gateRpc} onFinished={finished}>
      {body}
    </LpWritesProvider>
  );
}

function LpBody({ readers, mode, reloadKey, home, door, module }: { readers: LpReaders; mode: LpWriteMode; reloadKey: number; home?: LpHome; door?: LpDoorAnchor; module: boolean }) {
  const [params, setParams] = useSearchParams();
  const homeMint = home?.mint ?? null;
  const homePool = home?.pool ?? null;
  // On the home the token lives here, not in the address.
  const [heldMint, setHeldMint] = useState<string | null>(homeMint);
  const raw = homeMint ? null : params.get('mint');
  const parsed = raw ? parseMintInput(raw) : null;
  const mint = homeMint ? heldMint : parsed?.ok ? parsed.mint : null;
  const linkError = raw && parsed && !parsed.ok ? { raw, reason: parsed.reason } : null;
  // The coin to pair the token with (?pair=, the Open a pool form's Another coin): read with
  // every lookup of that token. A link from the other coin's page carries it too.
  const rawPair = homeMint ? null : params.get('pair');
  const parsedPair = rawPair ? parseMintInput(rawPair) : null;
  const pair = parsedPair?.ok ? parsedPair.mint : null;
  const onMint = useCallback(
    (m: string | null) => {
      if (homeMint) {
        setHeldMint(m);
        return;
      }
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        // Another token: the coin chosen for the last one is not carried over.
        if (m !== prev.get('mint')) next.delete('pair');
        if (m) next.set('mint', m);
        else next.delete('mint');
        return next;
      });
    },
    [homeMint, setParams],
  );
  const onPair = useCallback(
    (m: string | null) => {
      if (homeMint) return;
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (m) next.set('pair', m);
          else next.delete('pair');
          return next;
        },
        { replace: true },
      );
    },
    [homeMint, setParams],
  );
  const { publicKey } = useWallet();

  // The vault risk is said in the notice's Risks drop-down, not on the page (owner, 2026-10-17).
  const disclosure = <LpDisclosure programId={readers.programId} mode={mode} programBelow={!homeMint} bare={Boolean(homeMint)} />;
  const writesTop = mode !== 'off' && <LpWritesTop />;
  const tierRead = useFeeTiers(readers);
  // Remove liquidity (the finder's third button) brings the positions onto the screen:
  // that is where every Remove button is. The section takes focus, so a keyboard and a
  // screen reader land there too.
  const positionsRef = useRef<HTMLElement | null>(null);
  const toPositions = useCallback(() => {
    const el = positionsRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    bringIntoView(el, { block: 'start' });
  }, []);
  // The other way round: Add more liquidity on a position goes to the finder. The
  // positions list does not look pools up or open Add forms; the finder does both, so the
  // press is handed to it with the token and the pool that share is in. The finder then
  // brings its answer onto the screen, as for any lookup the visitor asked for.
  const finderRef = useRef<PoolFinderHandle | null>(null);
  const addMore = useCallback((tokenMint: string, pool: string) => finderRef.current?.addTo(tokenMint, pool), []);
  // Every pool, under the finder: a View there is a lookup in the finder, like a picked token.
  const view = useCallback((tokenMint: string) => finderRef.current?.show(tokenMint), []);
  // A row's Add: that pool's Add form, Add with one coin when it is paired with SOL.
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  // A room's own pool rises as the Add sheet over the list (answer twenty-seven, cut 4): the
  // page stays where the card was and Back lands on it. Any other pool opens in the finder.
  const addFromList = useCallback(
    (tokenMint: string, pool: string, quoteMint: string) => {
      const room = sheetRoom(tokenMint);
      if (room && room.venueSolPool === pool) navigate(sheetHref(pathname, search, 'add', room.id), { state: SHEET_PRESS });
      else finderRef.current?.openAdd(tokenMint, { pool, ...(quoteMint === SOL_MINT ? { form: 'one' as const } : {}) });
    },
    [navigate, pathname, search],
  );
  // The LP door (island, answer twenty): ?mint=<token>&task=add[&pool=<address>] ends in Add with
  // one coin, of the pool named or of the token's deepest SOL pool, drawn at the top of the page
  // (answer twenty-two). Asked once, then dropped from the address, so a reload or Back does not
  // open the form again over what the visitor did since.
  const doorTask = homeMint ? null : params.get('task');
  const doorPool = params.get('pool');
  // The page holds the door's place until this section takes it, whether or not it draws one.
  useLayoutEffect(() => door?.claim(), [door]);
  // The sheet (island answer twenty-five, build 3): Add with one coin on the room's own pool, asked
  // once as the door asks it, so its form, or why it did not open, is drawn in the sheet. Before the
  // first paint: a frame of the section without its door dropped the sheet 320 px and back.
  const sheet = useSheet();
  useLayoutEffect(() => {
    if (!sheet || !homeMint || !homePool || !finderRef.current) return;
    finderRef.current.openAdd(homeMint, { form: 'one', top: true, pool: homePool });
  }, [sheet, homeMint, homePool]);
  useEffect(() => {
    if (doorTask !== 'add' || !mint || !finderRef.current) return;
    finderRef.current.openAdd(mint, { form: 'one', top: true, ...(doorPool ? { pool: doorPool } : { quote: SOL_MINT }) });
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('task');
        next.delete('pool');
        return next;
      },
      { replace: true },
    );
  }, [doorTask, doorPool, mint, setParams]);
  // ?task=create (the Open a pool form's link to the other coin's page): its form, once.
  useEffect(() => {
    if (doorTask !== 'create' || !mint || !finderRef.current) return;
    finderRef.current.openCreate(mint);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('task');
        return next;
      },
      { replace: true },
    );
  }, [doorTask, mint, setParams]);
  // "Add to another pool", under a confirmed withdrawal, brings that list onto the screen
  // and sends focus there, as Remove liquidity does for the positions. Offered only where
  // the list can be drawn.
  const allPoolsRef = useRef<HTMLElement | null>(null);
  const toAllPools = useCallback(() => {
    const el = allPoolsRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    bringIntoView(el, { block: 'start' });
  }, []);
  // A link with ?priced=<a pairing coin> lists the pools priced in it instead (pricedIn.ts): what its community shares.
  // Its own parameter, never the finder's ?mint= (a chip, a typed token, a row's View or Add, Add more liquidity all write
  // that): one address always shows one list, and nothing the visitor presses swaps the list under them.
  const priced = homeMint ? null : params.get('priced');
  const pricedIn = useMemo(() => pricedInCoin(priced), [priced]);
  // The list is what such a link is for: brought onto the screen when the page opens on it, and kept on the screen
  // when Every pool drops the coin (the app puts the window at the top on the first change of address, App.tsx).
  const listOnScreen = useRef(pricedIn !== null);
  const everyPool = useCallback(() => {
    listOnScreen.current = true;
  }, []);
  useEffect(() => {
    if (!listOnScreen.current) return;
    listOnScreen.current = false;
    toAllPools();
  }, [pricedIn, toAllPools]);
  const allPools = (
    <VenuePoolList readers={readers} reloadKey={reloadKey} onView={view} onAdd={addFromList} sectionRef={allPoolsRef} pricedIn={pricedIn} onEveryPool={everyPool} />
  );
  const finder = (
    <PoolFinder
      ref={finderRef}
      readers={readers}
      mint={mint}
      onMint={onMint}
      linkError={linkError}
      reloadKey={reloadKey}
      wantOutside={mode === 'on'}
      feeTiers={tierRead}
      onRemove={toPositions}
      only={homePool ?? undefined}
      doorAt={door?.at}
      doorAsked={doorTask === 'add' && mint !== null}
      pair={pair}
      onPair={homeMint ? undefined : onPair}
    />
  );
  const positions = (
    <YourPositions
      readers={readers}
      owner={publicKey ?? null}
      reloadKey={reloadKey}
      sectionRef={positionsRef}
      onAddMore={addMore}
      onAllPools={readers.listPools && !homeMint && !module ? toAllPools : undefined}
    />
  );

  if (homeMint && sheet) {
    return (
      <div className="flex flex-col gap-3" data-testid="lp-section" data-lp-mode={mode} data-lp-sheet="">
        {writesTop}
        {finder}
      </div>
    );
  }

  // The sheet's Every pool: find a pool and add to it, or open one; then what you hold, with Remove and Claim fees.
  if (module) {
    return (
      <div className="flex flex-col gap-4" data-testid="lp-section" data-lp-mode={mode} data-lp-module="">
        {writesTop}
        {finder}
        {positions}
      </div>
    );
  }

  if (homeMint) {
    return (
      <div className="flex flex-col gap-3" data-testid="lp-section" data-lp-mode={mode} data-lp-home="">
        <LpEarnLine />
        {writesTop}
        {finder}
        {/* No Your positions card: each Add form carries its own Connect, and a wallet's
            shares are on the Pools page (/pools). The full notice is one drop-down. */}
        {disclosure}
      </div>
    );
  }

  // Actions first, under the one line on earning; then what you hold (owner, 2026-11-08: "move the
  // positions the user has above the liquidity pools"); then every pool, and everyone's positions;
  // then the rates and the routes; the long notice last.
  return (
    <div className="flex flex-col gap-4" data-testid="lp-section" data-lp-mode={mode}>
      <LpEarnLine />
      {writesTop}
      {finder}
      {positions}
      {allPools}
      <EveryPosition readers={readers} owner={publicKey ?? null} reloadKey={reloadKey} />
      <Rates read={tierRead} />
      <Routes />
      {disclosure}
    </div>
  );
}


/**
 * One line saying fees grow the shares, and where the earning cards are. It stands above the
 * finder at every size, in the page as it is drawn, so it is on the first screen and a
 * screen reader hears it first. The finder's three buttons still fit under it on the
 * shortest phone (e2e/tab-target-size.spec.ts pins both).
 */
function LpEarnLine() {
  return (
    <p data-testid="lp-earn-line" className="px-1 text-white/85 text-[13px] leading-snug fx-solana-lp-b-earn">
      Fees grow your pool shares.
    </p>
  );
}

/** At the top of the section: why adding and removing are not offered, and any liquidity change still landing. */
function LpWritesTop() {
  const writes = useLpWrites();
  if (!writes) return null;
  const { api, cfg, pending } = writes;
  return (
    <>
      <LpGateBanner writes={writes} />
      {/* The notes hold their pools from the first render; the card needs the write code for its links and checks. */}
      {pending.notes.length > 0 && api && cfg && (
        <PendingTradeCard
          state={pending}
          explorerUrl={(sig) => api.explorerTxUrl(sig, cfg.cluster)}
          title="Your last liquidity change may still be landing"
          testId="lp-pending"
          lead={
            // "Sent, do not send again" stays in view; why, one press away.
            <Tell tone="warn" short="Sent, not confirmed: do not send again">
              <p>Sent, not confirmed yet. Adding or removing on that pool stays off until it is checked.</p>
              <p>
                It may still go through. Sending it again could make you pay twice, or take out more than you meant. Another browser tab
                does not know about it.
              </p>
            </Tell>
          }
          describe={(n) => (
            <>
              <Row label="Pool" value={n.pool ?? 'not read back: all pools held until checked'} mono={n.pool !== null} />
              <Row label="What" value={isLpKind(n.kind) ? NOTE_WHAT[n.kind] : 'a liquidity change'} mono={false} />
            </>
          )}
        />
      )}
    </>
  );
}

/** What each liquidity note did, in a person's words. A Record, so a new kind must say. */
const NOTE_WHAT: Record<LpKind, string> = {
  'lp-deposit': 'adding liquidity',
  'lp-withdraw': 'removing liquidity',
  'lp-create': 'opening a pool. Opening another pool stays off until this is checked.',
  'lp-restart': 'restarting a pool at the market price',
};

/** The section's one sentence about what it can do, by LP's mode (spec 4.3). */
const DISCLOSURE_NOTICE: Record<LpWriteMode, string> = {
  off: 'This section only reads. Adding and removing liquidity here is not switched on yet.',
  on: 'Opening a pool, adding and removing liquidity here send real transactions. Each one is read again, checked and test-run on the network before your wallet is asked to sign. What this page says a pool or a position earned is measured from the chain, and is never a forecast.',
  'withdraw-only':
    'Adding liquidity from this site is paused right now. Removing it still works, and each removal is checked and test-run before your wallet is asked to sign.',
};

export function LpDisclosure({ programId, mode = 'off', programBelow = true, bare = false }: {
  programId: string;
  mode?: LpWriteMode;
  /** The home's card: the Risks drop-down alone, with the program's address inside it. */
  bare?: boolean;
  /** "The program" card is below on this page (the Pools tabs); the home has none, so it points at the tab. */
  programBelow?: boolean;
}) {
  // "The program" (VenueProgramCard) is the last section of every page that mounts this one.
  const risks = (
        <FinePrint summary="Risks">
          {/* The vault risk in one sentence, once on screen and now here (owner, 2026-10-17: "remove this warning from everywhere").
              It says the changes below have no outside audit and to add only what you can afford to lose, so they are not said twice. */}
          <p>{RISK_SHORT}</p>
          {/* True of the pool program RUNNING on mainnet since its keeper-fee upgrade, to the build that has
              create_lp_metadata, refuses a public opening on fee tier 0, holds a fee tier's fees inside limits,
              has the swap guard and lets a fee tier's keeper swap free of the fees.
              src/test/poolProgramCopy.test.ts ties it to the harness pin. */}
          <p>
            Our pool program is Raydium’s constant-product pool, with its admin keys changed, one added instruction that names pool
            share tokens, one added check that keeps the launch fee tier for launches, added fee limits, an added swap guard and a
            fee exemption for a fee tier’s keeper (see “The program”{' '}
            {programBelow ? 'below' : 'on the Pools page'}).
          </p>
          {/* Multisig read 2026-11-14, finalized slot 469,431,196: threshold 2 of 2 members, time_lock 172,800 (Squads #14),
              no config authority. The vault's powers are the pool program's admin instructions (update_pool_status,
              update_amm_config, create_amm_config, collect_protocol_fee) and its upgrade authority. Since the upgrade
              of 2026-11: collect_fund_fee is the fund owner's alone (the island's Workshop on both tiers, read
              2026-11-10), update_amm_config hands a tier's fund fee over only once (both tiers are handed over), a
              tier's fees are held inside the program's ceilings (states/config.rs), and update_amm_config's
              setting 8 switches a tier's swap guard. Setting 9 names a tier's keeper, who since the keeper-fee
              upgrade swaps there free of the fees (proposal #34: the price robot, on both tiers). The ceiling is
              said in words: this page prints no fee figure that was not read from the chain (PoolsPage.test.tsx). */}
          <p>
            Read on chain 2026-11-14: one key is both the admin of pool program{' '}
            <span className="font-mono [overflow-wrap:anywhere]">EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT</span> and the only key that can replace it.
            That key is the team’s vault <span className="font-mono [overflow-wrap:anywhere]">GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd</span>, vault 0
            of the Squads multisig <span className="font-mono [overflow-wrap:anywhere]">EVGSnRZFWqjCaWR7z2xKbSXnuddY8upevEQK5HFmj6NK</span>. The multisig
            needs 2 of its 2 keys to approve anything the vault does. Since 2026-10-19 each approved action then waits 48 hours (a time
            lock of 172,800 seconds) before it can run. Only those 2 keys, together, can change its rules, and such a change waits 48
            hours too.
          </p>
          <p>
            The vault can switch off deposits, withdrawals or swaps on any pool. It can change any fee tier’s fees and who collects the
            venue’s share, and that applies to pools already open. The program holds those fees inside limits: a fee tier charges a
            trader at most four percent of a swap, and at most a fifth of that trading fee goes to the venue and the island together. On the
            two fee tiers open today the vault cannot collect the island’s share or send it anywhere else. It can switch the swap
            guard on or off for a fee tier, name a fee tier’s keeper, add fee tiers, collect the venue’s share of trading fees,
            and replace the program. Every pool’s coins sit in accounts that program controls, so a replacement could move them.
            If it switched off withdrawals on a pool, you could not take your money out of that pool until it switched them back
            on.
          </p>
          <p>
            A fee tier’s named keeper pays no trade fee and no creator fee on its own swaps, so those swaps earn liquidity providers
            nothing. On both fee tiers open today the vault names the venue’s own price robot, wallet{' '}
            <span className="font-mono [overflow-wrap:anywhere]">9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz</span>. Everyone else pays as before.
          </p>
          <p>
            Anyone can open a pool for any token, at any price. Jupiter does not send trades to these pools yet, so a pool earns fees
            only from trades sent to it by this site’s own swap, or by someone using the pool program directly. While the swap guard
            is on, directly means sent by the wallet itself: the pool refuses a trade that another program makes. When the price
            moves, liquidity providers can end up with less than if they had just held both tokens.
          </p>
          <p>{DISCLOSURE_NOTICE[mode]}</p>
        </FinePrint>
  );
  // The program's address is in the drop-down's second paragraph, so the bare form loses nothing.
  if (bare) return <section data-testid="lp-disclosure" aria-label="Before you provide liquidity">{risks}</section>;
  return (
    <section data-testid="lp-disclosure" aria-label="Before you provide liquidity" className="fx-rise">
      <Card title="Before you provide liquidity" art={<CardArt pageId="solana-lp" idx={0} />} className="fx-solana-lp-b-band">
        <Row label="Pool program" value={programId} />
        {risks}
      </Card>
    </section>
  );
}

/** The section's one read of the fee tiers: the Rates card prints it, and the Open a pool card says its account deposits. */
function useFeeTiers(readers: LpReaders): FeeTierRead | null {
  const [read, setRead] = useState<FeeTierRead | null>(null);
  useEffect(() => {
    let live = true;
    readers.feeTiers().then(
      (r) => {
        if (live) setRead(r);
      },
      (e: unknown) => {
        if (live) setRead({ kind: 'unread', detail: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      live = false;
    };
  }, [readers]);
  return read;
}
