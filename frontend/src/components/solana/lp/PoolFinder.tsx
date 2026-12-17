import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';
import { parseMintInput } from '../../../lib/solana/lp/mintInput';
import { assessPools, type PoolHealth } from '../../../lib/solana/lp/poolHealth';
import { emptyTwins } from '../../../lib/solana/lp/poolList';
import type { TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { LAUNCH_TIER_POOL, type FeeTierRead, type PoolSearch, type PoolSearchRead } from '../../../lib/solana/lp/poolFinder';
import type { OutsidePrice } from '../../../lib/solana/lp/outsidePrice';
import { choosePair, type PairChoice } from '../../../lib/solana/lp/outsideCoin';
import { QUOTE_COINS_IN_TURN, otherSideLine, quoteCoin, quotesFor, searchedCoinsOr, type QuoteCoin } from '../../../lib/solana/lp/quotes';
import { siteTokens } from '../../../lib/solana/lp/siteTokens';
import { useActiveBungalowId } from '../../../hooks/useActiveBungalowId';
import { Card, Field, Notice } from '../curve/ui';
import { CardArt } from '../../ui/CardArt';
import { FinePrint } from '../../ui/FinePrint';
import { TOGGLE_CLS, inputCls, inputStyle } from '../curve/uiFormat';
import { TokenSafetyCard } from './TokenSafetyCard';
import { PoolCard, UnreadPoolCard } from './PoolCard';
import { CreatePoolCard } from './CreatePoolCard';
import { depositOffer, lpHeld, priceWarned } from './offers';
import { useLpWrites } from './useLpWrites';
import type { LpReaders } from './readers';
import { DoorPortal, LpDoorFrame } from './LpDoorFrame';
import { LpDoorContext } from './lpDoor';
import { useSheet } from '../../sheet/sheetContext';
import { bringIntoView, holdPress } from '../../../lib/bringIntoView';

/** What a visitor came to do. The three are on the first screen, as buttons. */
export type LpTask = 'create' | 'add' | 'remove';

/**
 * A lookup the visitor asked to END in a form: once the answer for `mint` is in, the
 * panel for `task` opens by itself. `n` numbers the asks, so each is acted on once: a
 * panel the visitor closed is not opened again by a later re-read.
 */
export interface LpWish {
  task: 'create' | 'add';
  mint: string;
  n: number;
  /**
   * An 'add' wish for ONE pool, by its address: "Add more liquidity" on a position names
   * the pool that share is in. Such a wish goes to that pool or to nowhere. It never
   * opens another pool's Add form and never the open-a-pool form: the holder asked to add
   * to the pool they are already in, not to whichever pool is deepest today.
   */
  pool?: string;
  /** The form an 'add' wish opens: 'one' is Add with one coin (the LP door, island answer twenty). Absent: Add liquidity. */
  form?: 'one';
  /** An 'add' wish with no `pool` goes to the deepest pool paired with this coin (a mint), and to no other. */
  quote?: string;
  /**
   * Asked by the LP door (a room's Add SOL + coin, or ?task=add), not by a position: its
   * lines say "this pool", never "your position's pool", to someone who may hold none.
   */
  door?: true;
  /**
   * Asked by the door's link (?task=add): its form, or why it did not open, is drawn in the door
   * at the top of the page (LpDoorFrame), and nothing scrolls (island, answer twenty-two). A list
   * row's Add asks the same form, on the card where the visitor pressed.
   */
  top?: true;
}

/** How the LP door asks for an Add form (`openAdd`). */
export interface AddAsk {
  pool?: string;
  quote?: string;
  form?: 'one';
  /** The door's link: the form is drawn at the top (`LpWish.top`). */
  top?: boolean;
}

/** What the section can ask of the finder from outside it. */
export interface PoolFinderHandle {
  /**
   * Look `mint` up exactly as a press in the finder does, and end in the Add form of the
   * pool at `pool` (`LpWish.pool`). A position's "Add more liquidity" comes in this way,
   * so there is one lookup and one set of checks, whichever button started it.
   */
  addTo(mint: string, pool: string): void;
  /** Look `mint` up as a press in the finder does, ending in no form: a View in the list of every pool. */
  show(mint: string): void;
  /**
   * The LP door: look `mint` up as a press does and end in an Add form, of the pool named
   * (`ask.pool`, to that pool or to nowhere) or of the deepest pool paired with `ask.quote`.
   * `ask.form` 'one' opens Add with one coin. The same lookup and checks as every other press.
   */
  openAdd(mint: string, ask: AddAsk): void;
  /** A link's ?task=create: look `mint` up as a press does and end in the Open a pool form. */
  openCreate(mint: string): void;
}

/** Is this pool in the lookup's answer, read or not? A lookup that failed lists nothing. */
function listsPool(pools: PoolSearchRead, address: string): boolean {
  return pools.kind === 'ok' && pools.search.pools.some((p) => (p.kind === 'pool' ? p.view.address : p.address) === address);
}

/** This token's pools on the launch tier without a launch, which the list leaves out (poolFinder.ts). */
function launchTierLine(n: number): string {
  return n === 1
    ? '1 pool of this token was opened on the launch fee tier without a launch. This site does not list it, swap in it or add to it.'
    : `${n} pools of this token were opened on the launch fee tier without a launch. This site does not list them, swap in them or add to them.`;
}

/**
 * The line for a position's wish whose pool the lookup did not return. A lookup that
 * could not be read says that: it is never told as "your pool is not there". The pool's
 * own address is read with every such lookup (`also`), so the second line means the chain
 * answered and that address did not hold a pool for this token. Both end in the press
 * that works: the wish is spent, so Read again alone opens nothing.
 */
function unfoundText(pools: PoolSearchRead, pool: string, door = false): string {
  // Read, and on the launch tier without a launch: never "did not read".
  if (pools.kind === 'ok' && pools.search.launchTierPools.includes(pool)) return LAUNCH_TIER_POOL;
  if (door) {
    return pools.kind !== 'ok'
      ? `This token’s pools could not be read just now, so the Add form for this pool (${pool}) was not opened. Try again in a minute.`
      : `This pool (${pool}) did not read as a pool for this token just now, so its Add form did not open, and no other pool’s was opened in its place.`;
  }
  return pools.kind !== 'ok'
    ? `This token’s pools could not be read just now, so the Add form for your position’s pool (${pool}) was not opened. Press Add more liquidity on your position again.`
    : `Your position’s pool (${pool}) did not read as a pool for this token just now, so its Add form did not open, and no other pool’s was opened in its place. Press Add more liquidity on your position again in a minute.`;
}

// "Open a pool": the one name the site gives opening a pool, on this button, the card and its button.
const TASK_LABEL: Record<LpTask, string> = { create: 'Open a pool', add: 'Add liquidity', remove: 'Remove liquidity' };
/** Each task button's index-tab letter on /pools' sheet (styles/dwg-pools.css draws it from data-n). */
const TASK_TAB = ['A', 'B', 'C'] as const;
const TASK_LINE: Record<LpTask, string> = {
  create: 'Pick a token. You can pair it with any other coin.',
  add: 'Pick a token. If it has no pool yet, your deposit opens one.',
  remove: 'Shares you can take out have a Remove button under Your positions.',
};
/** Before a press, with a token already on the page: which token the first two buttons act on. */
const TOKEN_HERE_LINE = 'Open a pool and Add liquidity act on the token in the box below.';
/** The same, with a token already answered on the page: its form opens at once. */
const TASK_LINE_HERE: Record<'create' | 'add', string> = {
  create: 'The form opens under this token’s checks.',
  add: 'The form opens under this token’s checks. If it has no pool yet, your deposit opens one.',
};

type SearchState =
  | { status: 'idle' }
  | { status: 'loading'; mint: string }
  /**
   * `refreshing`: the last answer for this same mint, shown while it is read again.
   * `outsideAt`: when Jupiter's price was read (ms), or null when it was not asked.
   * `coins`: each pairing coin's own SOL price, by its mint, for the coins that were asked
   * (USDC, BAYLA). A pool paired with one is checked in that coin (poolHealth.ts), and a
   * coin missing here leaves its pools unchecked.
   */
  | {
      status: 'done';
      mint: string;
      safety: TokenSafety;
      pools: PoolSearchRead;
      outside: OutsidePrice | null;
      coins: CoinPrices;
      outsideAt: number | null;
      refreshing?: boolean;
      /**
       * The chain has answered and the outside price has not yet (island, answer forty-four): the
       * first answer of a search that names its pool (`also`), so that pool's form opens on the
       * chain's reads. The price follows in a second answer under the same key. Until then its
       * row reads "not read yet", a wish that names no pool waits (SearchResults), and the Open
       * a pool card is not drawn.
       */
      outsidePending?: true;
      /**
       * The coin the address asks to pair this token with (`?pair=`), as read with this lookup,
       * and where a pool of the two opens (outsideCoin.ts `choosePair`). Absent with no `?pair=`.
       */
      pair?: { mint: string; choice: PairChoice };
    };

/** Each pairing coin's own outside price in SOL, by its mint. */
export type CoinPrices = Readonly<Record<string, OutsidePrice>>;

type Done = Extract<SearchState, { status: 'done' }>;

/**
 * The search for `mint`. Results are stored with the question they answer (mint, nonce
 * and the section's reload key), so a late answer to an old question is never shown. A
 * re-read of the SAME mint keeps showing the last answer until the new one arrives, so
 * the cards and an open panel (with its outcome on screen) never unmount; only a
 * different mint reads as loading.
 *
 * `also`: a pool address to read whatever the index says (a position's own pool).
 */
function usePoolSearch(
  readers: LpReaders,
  mint: string | null,
  nonce: number,
  reloadKey: number,
  wantOutside: boolean,
  also: string | null,
  freshRead = false,
  pair: string | null = null,
): SearchState {
  // A pair coin is read with the token, and its pair's own pool address with the pools.
  const pairMint = pair !== null && pair !== mint ? pair : null;
  const key = mint ? `${mint}#${nonce}#${reloadKey}#${wantOutside ? 'o' : ''}#${also ?? ''}#${pairMint ?? ''}` : null;
  const [answer, setAnswer] = useState<{ key: string; value: Done } | null>(null);
  useEffect(() => {
    if (!mint || !key) return;
    let live = true;
    const finish = (value: Done) => {
      if (live) setAnswer({ key, value });
    };
    (async () => {
      const [safetyMap, pools] = await Promise.all([
        readers.safety(pairMint ? [mint, pairMint] : [mint]),
        pairMint
          ? readers.findPools(new PublicKey(mint), also ? [also] : undefined, [pairMint])
          : also
            ? readers.findPools(new PublicKey(mint), [also])
            : readers.findPools(new PublicKey(mint)),
      ]);
      const safety: TokenSafety = safetyMap.get(mint) ?? { kind: 'unread', mint, detail: 'no answer for this token' };
      const pairRead = pairMint ? { mint: pairMint, choice: choosePair(safety, safetyMap.get(pairMint) ?? { kind: 'unread', mint: pairMint, detail: 'no answer for this coin' }) } : null;
      // The outside price only matters when there is a pool to compare, or (with opening
      // pools offered, `wantOutside`) an opening price to check, and a token we could
      // read; it costs two Jupiter calls, so it is not asked for otherwise.
      const hasPool = pools.kind === 'ok' && pools.search.pools.some((p) => p.kind === 'pool');
      const decimals = safety.kind === 'read' ? safety.facts?.decimals ?? null : null;
      const ask = (hasPool || wantOutside) && decimals !== null && safety.kind === 'read' && safety.verdict !== 'blocked';
      // A pool paired with USDC or BAYLA is checked in that coin, which needs the coin's
      // own price: two more Jupiter calls each, so it is asked only for a coin that has a
      // pool here. (An opening priced in a coin reads that coin's price in its own panel.)
      const paired = new Set(pools.kind === 'ok' ? pools.search.pools.flatMap((p) => (p.kind === 'pool' ? [p.view.quote.mint] : [])) : []);
      // A coin off the list that a pool here is priced in: its price too, after the listed ones.
      const offList = new Map<string, QuoteCoin>();
      if (pools.kind === 'ok') for (const p of pools.search.pools) if (p.kind === 'pool' && p.view.quote.outside) offList.set(p.view.quote.mint, p.view.quote);
      const wanted = ask ? [...quotesFor(mint).filter((q) => !q.native && paired.has(q.mint)), ...offList.values()] : [];
      // A search that names its pool (`also`: the LP door, a position's Add more, the home card)
      // answers as soon as the chain has, when that pool was read. The shared price list is one
      // paced loop for everyone, and the first visitor of a quiet ten minutes waits for all of it:
      // 54 s on 2026-12-09, with every chain read in by 3.5 s. The price is a row and no gate
      // (answer twenty-seven), and Review reads it fresh (write/liquidity.ts). Only on a first
      // read: a re-read keeps the answer on screen, price and all, until the whole new one lands.
      const namedRead = also !== null && pools.kind === 'ok' && pools.search.pools.some((p) => p.kind === 'pool' && p.view.address === also);
      if (ask && namedRead && live) {
        const early: Done = { status: 'done', mint, safety, pools, outside: null, coins: {}, outsideAt: null, outsidePending: true, ...(pairRead ? { pair: pairRead } : {}) };
        setAnswer((last) => (last?.value.mint === mint ? last : { key, value: early }));
      }
      // A visitor's own Read again (`freshRead`) asks Jupiter itself; every other look, a link's
      // wish and a retry included, takes the shared list (outsidePrice.ts; answer twenty-four).
      const price = (m: string, d: number) => (freshRead ? readers.outsidePrice(m, d, { fresh: true }) : readers.outsidePrice(m, d));
      const [outside, ...coinPrices] = await Promise.all([ask ? price(mint, decimals) : null, ...wanted.map((q) => price(q.mint, q.decimals))]);
      const coins: Record<string, OutsidePrice> = {};
      wanted.forEach((q, i) => {
        coins[q.mint] = coinPrices[i]!;
      });
      finish({ status: 'done', mint, safety, pools, outside, coins, outsideAt: ask ? Date.now() : null, ...(pairRead ? { pair: pairRead } : {}) });
    })().catch((e: unknown) => {
      const detail = e instanceof Error ? e.message : String(e);
      finish({ status: 'done', mint, safety: { kind: 'unread', mint, detail }, pools: { kind: 'unread', detail, index: { kind: 'unread', detail } }, outside: null, coins: {}, outsideAt: null });
    });
    return () => {
      live = false;
    };
  }, [readers, mint, key, nonce, wantOutside, also, freshRead, pairMint]);
  if (!mint || !key) return { status: 'idle' };
  if (answer?.key === key) return answer.value;
  return answer?.value.mint === mint ? { ...answer.value, refreshing: true } : { status: 'loading', mint };
}

/**
 * `linkError`: a `?mint=` that did not parse. Its text is put back in the field with the
 * reason, rather than the field quietly coming up empty.
 */
export function PoolFinder({
  readers,
  mint,
  onMint,
  linkError = null,
  reloadKey = 0,
  wantOutside = false,
  feeTiers,
  onRemove,
  only,
  doorAt,
  doorAsked = false,
  pair = null,
  onPair,
  ref,
}: {
  /** For the section: a position's "Add more liquidity" starts its lookup here. */
  ref?: Ref<PoolFinderHandle>;
  readers: LpReaders;
  mint: string | null;
  onMint: (m: string | null) => void;
  linkError?: { raw: string; reason: string } | null;
  /** Bumped by the section after a liquidity flow finishes: read the same mint again. */
  reloadKey?: number;
  /**
   * Ask Jupiter for every readable, unblocked token, pool or not: opening a pool checks
   * its price against Jupiter's. Only when opening pools can be offered (LP mode 'on').
   */
  wantOutside?: boolean;
  /**
   * The section's one read of the fee tiers, or null while it reads: the Open a pool card
   * says the opening's account deposits from it. Required: left out, the card would say
   * "reading" for good.
   */
  feeTiers: FeeTierRead | null;
  /** Remove liquidity was pressed: the section brings the visitor's positions onto the screen. */
  onRemove?: () => void;
  /**
   * The home card (owner, 2026-10-16): this one pool's card, short, and nothing to search
   * with. No buttons, tokens or address field, no other pool, no Open a pool card. A token
   * check that found anything still shows, and so does every line about a read that failed.
   */
  only?: string;
  /** Where the door is drawn (PoolsPage: above its hero). Without it, at the top of the finder. */
  doorAt?: HTMLElement | null;
  /** The address asks for the door, and the form is not asked for yet: the door holds its place. */
  doorAsked?: boolean;
  /** The coin the address asks to pair the token with (`?pair=`): read with every lookup. */
  pair?: string | null;
  /** The Open a pool form's Another coin: the coin to pair with, written to the address. */
  onPair?: (m: string | null) => void;
}) {
  const [input, setInput] = useState(mint ?? linkError?.raw ?? '');
  const [error, setError] = useState<string | null>(linkError?.reason ?? null);
  const [nonce, setNonce] = useState(0);
  // True while the last re-read was the visitor's own "Read again": that one asks Jupiter itself.
  const [freshRead, setFreshRead] = useState(false);
  const again = useCallback((fresh: boolean) => {
    setFreshRead(fresh);
    setNonce((n) => n + 1);
  }, []);
  // A position's own pool, read with every lookup of its token from the press on (the
  // lookup otherwise reads only what the index and the worked-out addresses name). It is
  // kept, so a later re-read (after a deposit, say) never drops the card an open form sits
  // on, and it is only ever read with its own token's lookups.
  const [extra, setExtra] = useState<{ mint: string; pool: string } | null>(null);
  // The home card's pool is read with every lookup, as a position's pool is from its press on.
  const state = usePoolSearch(readers, mint, nonce, reloadKey, wantOutside, extra && extra.mint === mint ? extra.pool : only ?? null, freshRead, only ? null : pair);
  const reread = useCallback(() => again(true), [again]);
  // The home card reads again by itself when a read failed, a few times and spaced out: a busy
  // RPC answers a later ask more often than not, and the card has no field to press Find in.
  // Each try is a fresh lookup. After the last, Read again and the Pools page link stay on screen.
  const autoTries = useRef(0);
  const onlyFailed =
    Boolean(only) && state.status === 'done' && !state.refreshing &&
    (state.pools.kind !== 'ok' || state.safety.kind === 'unread' || !listsPool(state.pools, only!));
  useEffect(() => {
    if (!onlyFailed || autoTries.current >= ONLY_RETRY_MS.length) return;
    const t = setTimeout(() => {
      autoTries.current += 1;
      again(false);
    }, ONLY_RETRY_MS[autoTries.current]);
    return () => clearTimeout(t);
  }, [onlyFailed, state, again]);
  // A pool opened here opens one second after it lands, and the page reads it the moment
  // the opening confirms. Read in that second it is "not open yet": it takes no deposits,
  // so its pair reads as free and the card offered a second pool for it. One more read
  // when such a pool opens, with nothing pressed (`opensIn`; a far-off open time is not waited for).
  const opensIn = state.status === 'done' && !state.refreshing && state.pools.kind === 'ok' ? opensInSeconds(state.pools.search) : null;
  useEffect(() => {
    if (opensIn === null) return;
    const t = setTimeout(() => again(false), Number(opensIn) * 1000);
    return () => clearTimeout(t);
  }, [opensIn, again]);
  // A new ?mint= (a link, or back/forward) fills the field: adjusted during render, the
  // React way to follow a prop, rather than in an effect.
  const linkKey = mint ?? (linkError ? `bad:${linkError.raw}` : null);
  const [shownLink, setShownLink] = useState(linkKey);
  // The form the visitor's lookup should end in (LpWish). It is for one token and one
  // act: the page moving to another token drops it (Back, Forward, a link), and the card
  // that acts on it spends it (`spent`), so nothing later can act on it again.
  const [wish, setWish] = useState<LpWish | null>(null);
  // A position's wish whose pool the lookup did not return. The wish is spent and this is
  // the line the page keeps in its place (`unfoundText`). It is about one lookup of one
  // token: the next thing the visitor asks for, or the page moving to another token,
  // takes it away.
  const [unfound, setUnfound] = useState<{ mint: string; pool: string; door?: true; top?: true } | null>(null);
  if (linkKey !== shownLink) {
    setShownLink(linkKey);
    if (wish && wish.mint !== mint) setWish(null);
    if (unfound && unfound.mint !== mint) setUnfound(null);
    if (mint) {
      setInput(mint);
      setError(null);
    } else if (linkError) {
      setInput(linkError.raw);
      setError(linkError.reason);
    }
  }
  // A wish that names a pool the fresh answer does not list goes to nowhere, at once
  // (adjusted during render, like the link above). Left alive it would have nothing to
  // open now, and would open that pool's form by itself whenever a later read listed it.
  // A later answer that does list the pool takes the line away again.
  if (state.status === 'done' && !state.refreshing) {
    if (wish?.pool && wish.mint === state.mint && !listsPool(state.pools, wish.pool)) {
      setUnfound({ mint: wish.mint, pool: wish.pool, ...(wish.door ? { door: true as const } : {}), ...(wish.top ? { top: true as const } : {}) });
      setWish(null);
    } else if (unfound && unfound.mint === state.mint && listsPool(state.pools, unfound.pool)) setUnfound(null);
  }
  const unfoundLine = unfound && state.status === 'done' && unfound.mint === state.mint ? unfoundText(state.pools, unfound.pool, unfound.door) : null;
  // The pool a wish names, as the results are given it (`SearchResults` `named`): listed even when it is an empty twin.
  const namedPool = state.status === 'done' && !state.refreshing && wish?.task === 'add' && wish.mint === state.mint ? wish.pool ?? null : null;

  // A lookup the visitor asked for is brought onto the screen. On a phone the answer
  // begins below the fold, so a press on Find pools looked as if it had done nothing
  // (owner, 2026-10-03). A link that carries a token does not move the page by itself.
  const answerRef = useRef<HTMLDivElement>(null);
  const asked = useRef(false);
  // What the visitor came to do, and the form their next lookup should end in.
  const writes = useLpWrites();
  const canAdd = writes?.mode === 'on';
  const [task, setTask] = useState<LpTask | null>(null);
  const wishes = useRef(0);
  // A form the visitor opens while a lookup is still reading outranks the wish: the wish
  // is dropped (adjusted during render, like the link above). A lookup has no time limit,
  // and "Add more liquidity" sits one button from Remove: without this, a slow answer
  // closed a Remove form opened meanwhile and put an Add form in its place, or pulled the
  // page off a running one (review, 2026-10-04). The wish's own form opening is not
  // caught here: the card spends the wish in the same pass that opens it.
  const activeKey = writes?.active?.key ?? null;
  const [seenActive, setSeenActive] = useState(activeKey);
  if (activeKey !== seenActive) {
    setSeenActive(activeKey);
    if (activeKey !== null && wish) setWish(null);
  }
  // Without this a wish outlived its form: a deposit sent from it held the pool, the
  // target moved to the Open card and the page jumped off "Sent, do not send it again";
  // a pool just opened came back in the re-read and its Add form opened by itself; Back
  // then Forward reopened a form the visitor had closed (review, 2026-10-03).
  const spent = useCallback((n: number) => setWish((w) => (w?.n === n ? null : w)), []);
  const lookUp = useCallback(
    (next: string, want: LpWish['task'] | null, pool?: string, ask: Omit<AddAsk, 'pool'> & { door?: true } = {}) => {
      // The door's link draws its answer at the top, where the visitor already is.
      asked.current = !ask.top;
      // A look-up a press asked for draws a line above the tokens before its answer moves the page:
      // one row, so a double tap's second tap picked the token above (WebKit, Fable read 2026-11-24).
      // A link's or the sheet's own look-up (`top`) has no press: held then, on the spot of the
      // press that opened the sheet, it swallowed a prompt Back (Fable re-read, 2026-11-25).
      if (!ask.top) holdPress();
      wishes.current += 1;
      setUnfound(null);
      if (pool) setExtra({ mint: next, pool });
      setWish(
        want
          ? { task: want, mint: next, n: wishes.current, ...(pool ? { pool } : {}), ...(ask.form ? { form: ask.form } : {}), ...(ask.quote ? { quote: ask.quote } : {}), ...(ask.door ? { door: true as const } : {}), ...(ask.top ? { top: true as const } : {}) }
          : null,
      );
      if (next === mint) again(false);
      else onMint(next);
    },
    [mint, onMint, again],
  );
  // "Add more liquidity" on a position (the section passes it on). The token goes into
  // the box and is looked up like a picked one, so the holder sees which token and which
  // checks the form came from.
  useImperativeHandle(
    ref,
    () => ({
      addTo(next, pool) {
        setInput(next);
        setError(null);
        // The first card says what the page is now doing, not what was pressed there before.
        setTask('add');
        lookUp(next, 'add', pool);
      },
      show(next) {
        setInput(next);
        setError(null);
        lookUp(next, null);
      },
      openAdd(next, ask) {
        setInput(next);
        setError(null);
        setTask('add');
        lookUp(next, 'add', ask.pool, { form: ask.form, quote: ask.quote, door: true, top: ask.top });
      },
      openCreate(next) {
        setInput(next);
        setError(null);
        setTask('create');
        lookUp(next, canAdd ? 'create' : null);
      },
    }),
    [lookUp, canAdd],
  );
  useEffect(() => {
    if (!asked.current || state.status === 'idle') return;
    asked.current = false;
    bringIntoView(answerRef.current, { block: 'start' });
  }, [state.status, mint, nonce]);

  const submit = useCallback(() => {
    const p = parseMintInput(input);
    if (!p.ok) {
      setError(p.reason);
      return;
    }
    setError(null);
    // A typed address ends in a form only when the visitor said which one they want.
    lookUp(p.mint, canAdd && (task === 'create' || task === 'add') ? task : null);
  }, [input, lookUp, task, canAdd]);

  // One press looks a token up by its address, which a phone would otherwise have to
  // find, copy and paste. With adding switched on the press ends in a form: the one the
  // visitor chose, or adding (which opens the pool when there is none yet). With Remove
  // chosen it is only a lookup: nobody who asked to take liquidity out gets an Add form.
  const roomId = useActiveBungalowId();
  const tokens = useMemo(() => siteTokens(roomId), [roomId]);
  const pick = useCallback(
    (m: string) => {
      setInput(m);
      setError(null);
      lookUp(m, canAdd && task !== 'remove' ? (task === 'create' ? 'create' : 'add') : null);
    },
    [lookUp, task, canAdd],
  );
  // Create and Add: the tokens and the address box come onto the screen, only as far as they
  // are not on it yet, so the pressed button stays under the pointer. Remove: the section goes
  // to the positions. With a token already answered on the page (a ?mint= link, or an earlier
  // lookup), Create and Add go straight to its form, and nothing is read again. The card says
  // which token that is before the press, by where its address is, never by its name.
  const nextRef = useRef<HTMLFormElement>(null);
  // Measured after the press's own line is drawn above the tokens, not before it: measured
  // before, the line pushed Find pools under a phone's bottom bar.
  const [bringNext, setBringNext] = useState(0);
  useLayoutEffect(() => {
    if (bringNext) bringIntoView(nextRef.current, { block: 'nearest' });
  }, [bringNext]);
  const answered = state.status === 'idle' ? null : state.mint;
  const choose = useCallback(
    (t: LpTask) => {
      setTask(t);
      if (t === 'remove') {
        // Nobody who asked to take liquidity out gets an Add form from an earlier press.
        setWish(null);
        onRemove?.();
      } else if (answered && canAdd) {
        wishes.current += 1;
        setUnfound(null);
        setWish({ task: t, mint: answered, n: wishes.current });
      } else {
        // The address box sits under the tokens, so with it on the screen the tokens are too.
        setBringNext((n) => n + 1);
      }
    },
    [onRemove, answered, canAdd],
  );
  // Create and Add need adding switched on; Remove needs only the write code.
  const tasks: LpTask[] = !writes ? [] : canAdd ? ['create', 'add', 'remove'] : ['remove'];

  // The door (LpDoorFrame): drawn while its form is still to come and while anything is drawn in
  // it (`DoorPortal` holds it). A write layer that did not load leaves nothing to come.
  const [doorSlot, setDoorSlot] = useState<HTMLDivElement | null>(null);
  const [doorHeld, setDoorHeld] = useState(0);
  const holdDoor = useCallback(() => {
    setDoorHeld((n) => n + 1);
    return () => setDoorHeld((n) => n - 1);
  }, []);
  const doorPlace = useMemo(() => ({ slot: doorSlot, hold: holdDoor }), [doorSlot, holdDoor]);
  const doorMint = wish?.top ? wish.mint : mint;
  const doorWaits = (doorAsked || wish?.top === true) && writes !== null && writes.status !== 'load-failed';
  const doorFrame = (doorWaits || doorHeld > 0) && doorMint ? <LpDoorFrame mint={doorMint} waiting={doorHeld === 0} slotRef={setDoorSlot} /> : null;

  // In the sheet (island answer twenty-five, build 3) the door is the form, or why it did not
  // open; under it only what the read says while it reads or when it fails. The pool's card
  // the form rides on is not drawn (SearchResults).
  const sheet = useSheet() !== null;
  const rest = (
    <>
      {/* Named for a visitor, not for the buttons under it, which say what each does. */}
      {!only && <Card
        title={tasks.length > 0 ? 'Start here' : 'Find a pool'}
        art={<CardArt pageId="solana-lp" idx={2} />}
        // The spotlighted card: a survey beam runs along its top edge, still while its form is in use (fx-solana-lp-b.css).
        className="fx-solana-lp-b-band fx-solana-lp-b-lead"
      >
        {tasks.length > 0 && (
          <div data-testid="lp-tasks" className="space-y-2">
            <div className="flex gap-2" role="group" aria-label="What do you want to do?">
              {tasks.map((t, k) => (
                <button
                  key={t}
                  type="button"
                  data-n={TASK_TAB[k]}
                  className={`${task === t ? 'btn-primary' : 'btn-secondary'} flex-1 min-w-0 min-h-[48px] px-2 text-[13px] leading-tight`}
                  aria-pressed={task === t}
                  onClick={() => choose(t)}
                >
                  {TASK_LABEL[t]}
                </button>
              ))}
            </div>
            {/* Always mounted, so what a press changed is read out. Empty until something is chosen:
                on a phone each line here pushes the tokens under it off the first screen. */}
            <p role="status" className="text-white/75 text-[12px] leading-relaxed empty:hidden" data-testid="lp-task-line">
              {task
                ? task !== 'remove' && answered
                  ? TASK_LINE_HERE[task]
                  : TASK_LINE[task]
                : !canAdd
                  ? 'Adding and opening pools are paused here. Removing still works.'
                  : answered
                    ? TOKEN_HERE_LINE
                    : ''}
            </p>
          </div>
        )}
        {tokens.length > 0 && (
          <div data-testid="lp-site-tokens" className="space-y-1.5">
            <p className="text-white/75 text-[12px]">{canAdd ? 'Then pick a token' : 'Tokens on this site'}</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Tokens with a room on this site">
              {tokens.map((t) => (
                <button
                  key={t.mint}
                  type="button"
                  className={`${TOGGLE_CLS} !flex-none px-4 text-[13px] font-semibold`}
                  style={{ background: mint === t.mint ? 'rgba(45,139,78,0.45)' : 'rgba(0,0,0,0.45)', border: '1px solid rgba(255,255,255,0.18)' }}
                  aria-pressed={mint === t.mint}
                  onClick={() => pick(t.mint)}
                >
                  {t.symbol}
                </button>
              ))}
            </div>
          </div>
        )}
        <form
          ref={nextRef}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {tokens.length > 0 && <p className="text-white/75 text-[12px] mb-1.5">Or by address:</p>}
          {/* The warning on names stays on screen at the field: a copied name is how a fake token gets in. */}
          <Field label="Token mint address" hint="The token’s address, not its name: anyone can copy a name." error={error}>
            {(a11y) => (
              <input
                {...a11y}
                className={`${inputCls} font-mono`}
                style={inputStyle}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  // The refusal was about the text that was there: it does not stay over a new one.
                  setError(null);
                }}
                autoComplete="off"
                spellCheck={false}
                inputMode="text"
              />
            )}
          </Field>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn-primary min-h-[44px] px-4 text-[13px]">
              Find pools
            </button>
            {state.status === 'done' && (
              <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={() => again(true)} data-fx-sheen="">
                Read again
              </button>
            )}
          </div>
        </form>
        {tokens.length > 0 && (
          <FinePrint summary="Details" testId="lp-site-tokens-note">
            <p>The buttons are the tokens with a room on this site. Each is looked up by its address from this site’s own list, not by its name.</p>
          </FinePrint>
        )}
      </Card>}

      {/* Where a lookup the visitor asked for scrolls to. The page's scroll-padding
          (index.css) keeps it clear of the fixed bar and the tabs. */}
      <div ref={answerRef} data-testid="lp-answer" />

      <p role="status" aria-live="polite" className="sr-only" data-testid="lp-status">
        {state.status === 'loading' ? 'Reading the token and its pools.' : state.status === 'done' ? `${only ? announceOne(state, only) : announce(state, namedPool)}${unfoundLine ? ` ${unfoundLine}` : ''}` : ''}
      </p>

      {state.status === 'loading' && <p className="text-white/70 text-[13px]">Reading the token and its pools from the chain…</p>}
      {state.status === 'done' && state.refreshing && <p className="text-white/55 text-[12px]">Reading the token and its pools again…</p>}
      {/* Right under where the lookup scrolled to, so it is the first thing read; the door's link's, in the door. */}
      {unfoundLine && (
        <DoorPortal when={unfound?.top === true}>
          <div data-testid="lp-wish-unfound" className="text-[13px] leading-relaxed [overflow-wrap:anywhere]">
            <Notice tone="warn">{unfoundLine === LAUNCH_TIER_POOL ? <strong>{unfoundLine}</strong> : unfoundLine}</Notice>
          </div>
        </DoorPortal>

      )}
      {state.status === 'done' && (
        <SearchResults
          state={state}
          readers={readers}
          feeTiers={feeTiers}
          onReread={reread}
          wish={wish && !state.refreshing && wish.mint === state.mint ? wish : null}
          onActed={spent}
          only={only}
          onRetry={reread}
          onPair={onPair}
        />
      )}
    </>
  );
  const finder = (
    // In the sheet the door is all that is drawn: no gap is kept for the finder under it.
    <section data-testid="lp-finder" aria-label="Find pools for a token" className={sheet ? undefined : 'space-y-4'}>
      {doorFrame && (doorAt ? createPortal(doorFrame, doorAt) : doorFrame)}
      {rest}
    </section>
  );
  return <LpDoorContext.Provider value={doorPlace}>{finder}</LpDoorContext.Provider>;
}

const count = (n: number, one: string, many: string) => (n === 1 ? `One ${one}` : `${n} ${many}`);

/** Pools of this token priced in a coin this site never prices a pool in (poolFinder.ts `other-pair`). */
const otherPairsLine = (n: number) =>
  `${count(n, 'pool pairs', 'pools pair')} this token with a coin this site never prices a pool in (one that keeps back part of every transfer, say), so ${n === 1 ? 'it is' : 'they are'} not shown.`;

/** The home card's line: it shows one pool, so it speaks of that one, never of a count it does not show. */
function announceOne(s: Extract<SearchState, { status: 'done' }>, only: string): string {
  const read = s.pools.kind === 'ok' && s.pools.search.pools.some((p) => p.kind === 'pool' && p.view.address === only);
  const parts = [read ? 'The pool was read.' : 'The pool could not be read.'];
  if (s.safety.kind !== 'read') parts.push('The token could not be read.');
  else if (s.safety.verdict === 'blocked') parts.push('This site does not open or add to pools for this token.');
  return parts.join(' ');
}

/**
 * The pools a search leaves off its list: an empty pool whose pair has another with money in
 * (poolList.ts `emptyTwins`, as on All pools), unless a wish names that very pool: a link to a
 * pool always opens it.
 */
function hiddenTwins(search: PoolSearch, named: string | null): Set<string> {
  const hidden = emptyTwins(search.pools.flatMap((p) => (p.kind === 'pool' ? [p.view] : [])));
  if (named !== null) hidden.delete(named);
  return hidden;
}

function announce(s: Extract<SearchState, { status: 'done' }>, named: string | null): string {
  if (s.pools.kind === 'unread') return 'The pools could not be read.';
  const { pools, index } = s.pools.search;
  const hidden = hiddenTwins(s.pools.search, named);
  const read = pools.filter((p) => p.kind === 'pool').length - hidden.size;
  const unread = pools.length - read - hidden.size;
  // A pairing coin looked up as the token (USDC, BAYLA) was searched only against the
  // coins that outrank it. "No pools" then names those coins, and the line says where its
  // pool with a lower coin is: a pair that was never looked for is not said to have none.
  const none = quoteCoin(s.mint) ? `No pools pairing this token with ${searchedCoinsOr(s.mint)} found.` : 'No pools found for this token.';
  const parts = [read === 0 ? none : `${count(read, 'pool', 'pools')} found for this token.`];
  const otherSide = otherSideLine(s.mint);
  if (otherSide) parts.push(otherSide);
  if (unread) parts.push(`${count(unread, 'more pool', 'more pools')} could not be read.`);
  if (index.kind === 'unread') parts.push('Our pool index could not be read, so there may be other pools.');
  else if (index.truncated) parts.push('Our pool index returned its maximum, so there may be more pools.');
  if (s.safety.kind !== 'read') parts.push('The token could not be read.');
  else if (s.safety.verdict === 'blocked') parts.push('This site does not open or add to pools for this token.');
  return parts.join(' ');
}

function SearchResults({
  state,
  readers,
  feeTiers,
  onReread,
  wish,
  onActed,
  only,
  onRetry,
  onPair,
}: {
  /** The Open a pool form's Another coin (PoolFinder `onPair`). */
  onPair?: (m: string | null) => void;
  /** The home card's one pool (PoolFinder `only`). */
  only?: string;
  /** The home card's Read again. */
  onRetry?: () => void;
  state: Extract<SearchState, { status: 'done' }>;
  /** For each pool card's own past, read on a press. */
  readers: LpReaders;
  feeTiers: FeeTierRead | null;
  onReread: () => void;
  wish: LpWish | null;
  /** A card acted on wish number `n`: it is spent. */
  onActed: (n: number) => void;
}) {
  const { safety, pools, outside, coins, outsideAt, mint } = state;
  const writes = useLpWrites();
  const sheet = useSheet() !== null;
  const decimals = safety.kind === 'read' ? safety.facts?.decimals ?? null : null;
  // One check per pool, shared by its card and by the "Open a pool" card. All of them
  // together (`assessPools`): the launch pool this search read is the other pools'
  // reference when Jupiter has no route.
  const healths = useMemo(() => {
    if (pools.kind !== 'ok') return new Map<string, PoolHealth>();
    const views = pools.search.pools.flatMap((p) => (p.kind === 'pool' ? [p.view] : []));
    return assessPools({ views, tokenDecimals: decimals, chainNow: pools.search.chainNow, outside, coins, safety });
  }, [pools, decimals, outside, coins, safety]);
  // Where a wish ends. Adding goes to the first pool in the list (the deepest of its coin)
  // that offers it with no price warning; with none, and for creating, it goes to the
  // "Open a pool" card, which opens its form or says why not.
  // A pool whose price is off, or was compared with nothing, takes deposits now (owner
  // ruling 2026-10-04), and the list is deepest first. So "the first that offers it" sent
  // the visitor, by itself, into a deep pool at a wrong price while the Open card on the
  // same page suggested the pool at the market (review, 2026-10-04). Such a pool is the
  // wish's answer only when no other pool offers adding: a warning never takes the form
  // away, and its form says the warning. The same rule as the card's (`createAdvice`).
  // A wish that names its pool (`LpWish.pool`) is for that pool alone: its Add form when
  // the pool offers adding, else its card, brought onto the screen so the pool's own
  // reason is what is read. It is never passed on to another pool or to the Open card.
  const gate = writes?.gate ?? null;
  const mode = writes?.mode ?? 'off';
  const notes = writes?.pending.notes;
  const named = wish?.task === 'add' ? wish.pool ?? null : null;
  // An early answer (`outsidePending`): the chain's reads without the outside price.
  const early = state.outsidePending === true;
  const addTo = useMemo(() => {
    if (wish?.task !== 'add' || pools.kind !== 'ok' || !notes) return null;
    // A wish that names no pool is placed by each pool's price check (`priceWarned` below),
    // so on an early answer it waits for the price, as it always did.
    if (early && named === null) return null;
    let warned: string | null = null;
    const quote = named === null ? wish.quote ?? null : null;
    for (const p of pools.search.pools) {
      if (p.kind !== 'pool' || (named !== null && p.view.address !== named)) continue;
      if (quote !== null && p.view.quote.mint !== quote) continue;
      const health = healths.get(p.view.address);
      const offer = health ? depositOffer({ mode, gate, health, held: lpHeld(notes, p.view.address, 'add') }) : null;
      // A restart (restart.ts) only when the wish named this very pool: never picked for a visitor.
      if (!health || (offer !== 'offer' && !(offer === 'restart' && named !== null))) continue;
      if (!priceWarned(health)) return p.view.address;
      warned ??= p.view.address;
    }
    // A wish that names its pool looked at that pool alone, so it gets it whatever its price.
    return warned;
  }, [wish, named, pools, healths, mode, gate, notes, early]);
  // Waits for the gate: until it has answered, no pool can say whether it offers adding.
  const gateAnswered = writes !== null && writes.status !== 'loading' && gate !== null;
  // On an early answer only the pool the wish named opens, and only its form: a named pool
  // that cannot offer adding as read (its card, `showNamed`) waits for the whole answer too.
  const due = wish && gateAnswered && (!early || addTo !== null) ? wish.n : 0;
  const openCreate = wish && named === null && (wish.task === 'create' || addTo === null) ? due : 0;
  // The named pool cannot open its form: its card is shown instead, once.
  const showNamed = named !== null && addTo === null ? due : 0;
  // The coins this lookup searched (all three for an ordinary token; only the coins that
  // outrank it for USDC or BAYLA), and for such a coin where its pool with a lower coin
  // is. The list said "SOL, USDC or BAYLA" whatever was searched: for USDC that told a
  // pair nobody looked for as "none", and USDC with USDC is no pair at all.
  const searched = searchedCoinsOr(mint);
  const otherSide = only ? null : otherSideLine(mint);
  // The home card: its one pool, read or not, and a pool a position's Add more liquidity named.
  // Otherwise every pool but an empty twin (`hiddenTwins`).
  const hidden = useMemo(() => (pools.kind === 'ok' ? hiddenTwins(pools.search, named) : new Set<string>()), [pools, named]);
  const listed =
    pools.kind === 'ok'
      ? pools.search.pools.filter((p) => {
          const at = p.kind === 'pool' ? p.view.address : p.address;
          return only ? at === only || at === named : at === named || !hidden.has(at);
        })
      : [];
  // The token's card stays whenever its check found anything, or could not run.
  const tokenClean = safety.kind === 'read' && safety.verdict === 'ok' && safety.warnings.length === 0;
  return (
    <div className="space-y-4">
      {only && safety.kind === 'unread' ? (
        // The home card: a token that could not be read is one line, not a card. Nothing is called checked.
        <div data-testid="token-safety" data-verdict="unread" className="space-y-2">
          <Notice tone="warn">This token could not be read just now, so nothing on this card counts as checked.</Notice>
          {/* Once per card: when the pool did not read either, its line below carries the way on. */}
          {listed.length > 0 && <OnlyWayOn mint={mint} pool={only} onRetry={onRetry} />}
        </div>
      ) : (
        (!only || !tokenClean) && <TokenSafetyCard mint={mint} safety={safety} />
      )}
      {pools.kind === 'unread' && only ? (
        <div data-testid="lp-only-unread" className="space-y-2">
          <Notice tone="warn">The pool could not be read just now.</Notice>
          <OnlyWayOn mint={mint} pool={only} onRetry={onRetry} />
        </div>
      ) : pools.kind === 'unread' ? (
        <Card title="Pools" art={<CardArt pageId="solana-lp" idx={6} />} className="fx-solana-lp-b-band">
          <Notice tone="warn">
            We could not read the pools ({pools.detail}). That is a problem on our side; it does not mean there are none.
          </Notice>
        </Card>
      ) : (
        <div data-testid="lp-pools" className="space-y-3">
          {!only && <IndexNote read={pools} />}
          {only && listed.length === 0 ? (
            <div data-testid="lp-only-unread" className="space-y-2">
              <Notice tone="warn">The pool could not be read just now.</Notice>
              <OnlyWayOn mint={mint} pool={only} onRetry={onRetry} />
            </div>
          ) : pools.search.pools.length === 0 ? (
            <Card title="Pools" art={<CardArt pageId="solana-lp" idx={6} />} className="fx-solana-lp-b-band">
              <p data-testid="lp-no-pools">
                {pools.search.index.kind !== 'ok'
                  ? `No pools pairing this token with ${searched} found at the addresses we could check.`
                  : pools.search.index.truncated
                    ? `None of the pools our index returned pairs this token with ${searched}. It returned its maximum, so there may be more.`
                    : `No pools pairing this token with ${searched} found.`}
                {otherSide && ` ${otherSide}`}
              </p>
              {pools.search.otherPairs > 0 && (
                <Notice>
                  {otherPairsLine(pools.search.otherPairs)}
                </Notice>
              )}
            </Card>
          ) : (
            // In the sheet the card is not drawn: its form is drawn in the door (DoorPortal), its checks still run.
            <div hidden={sheet || undefined}>
            <ul className="space-y-3" aria-label={only ? 'The pool' : `Pools: ${QUOTE_COINS_IN_TURN}, the deepest of each first`}>
              {listed.map((p) =>
                p.kind === 'pool' ? (
                  <PoolCard
                    key={p.view.address}
                    view={p.view}
                    tokenDecimals={decimals}
                    safety={safety}
                    chainNow={pools.search.chainNow}
                    readers={readers}
                    health={healths.get(p.view.address)!}
                    openNow={wish && addTo === p.view.address ? wish.n : 0}
                    openForm={wish && addTo === p.view.address ? wish.form : undefined}
                    showNow={named === p.view.address ? showNamed : 0}
                    fromDoor={named === p.view.address && wish?.door === true}
                    atTop={wish?.top === true && (addTo === p.view.address || named === p.view.address)}
                    onActed={onActed}
                  />
                ) : (
                  <UnreadPoolCard key={p.address} entry={p} showNow={named === p.address ? showNamed : 0} onActed={onActed} />
                ),
              )}
            </ul>
            </div>
          )}
          {/* The notes under the list, at the cards' size (a Notice sets no size of its own). */}
          {!only && pools.search.pools.length > 0 && pools.search.otherPairs > 0 && (
            <div className="text-[12px] leading-relaxed">
              <Notice>{otherPairsLine(pools.search.otherPairs)}</Notice>
            </div>
          )}
          {!only && pools.search.launchTierPools.length > 0 && (
            <div className="text-[12px] leading-relaxed">
              <Notice tone="warn">
                <strong>{launchTierLine(pools.search.launchTierPools.length)}</strong>
              </Notice>
            </div>
          )}
          {/* Pools priced in this token, a coin off the list: each is another token's pool, listed on its page. */}
          {!only && (pools.search.listedUnder?.length ?? 0) > 0 && (
            <div data-testid="lp-listed-under" className="text-[12px] leading-relaxed">
              <Notice>
                {count(pools.search.listedUnder!.length, 'pool is', 'pools are')} priced in this token. Each is listed under its other coin:{' '}
                {pools.search.listedUnder!.map((u, i) => (
                  <span key={u.pool}>
                    {i > 0 && ', '}
                    <Link className="underline font-mono [overflow-wrap:anywhere]" to={`/pools?mint=${u.tokenMint}`}>
                      {u.tokenMint}
                    </Link>
                  </span>
                ))}
                .
              </Notice>
            </div>
          )}
          {/* With pools listed there is no "no pools" sentence to carry it, so it is said under the list,
              once: the Open a pool card below does not say it again. */}
          {pools.search.pools.length > 0 && otherSide && (
            <div data-testid="lp-other-side" className="text-[12px] leading-relaxed">
              <Notice short="Other pairs open from the other coin">{otherSide}</Notice>
            </div>
          )}
        </div>
      )}
      {!only && !state.outsidePending && <CreatePoolCard
        mint={mint}
        safety={safety}
        decimals={decimals}
        search={pools}
        healths={healths}
        outside={outside}
        outsideAt={outsideAt}
        feeTiers={feeTiers}
        readNameRecordCost={readers.nameRecordCost}
        onReread={onReread}
        refreshing={state.refreshing === true}
        openNow={openCreate}
        onActed={onActed}
        pairChoice={state.pair ?? null}
        onPair={onPair}
      />}
    </div>
  );
}

/** How long the home card waits before each read it tries again by itself (PoolFinder `only`). */
const ONLY_RETRY_MS = [2_000, 6_000, 15_000] as const;

/** A pool opening within this many seconds of the read is read again when it opens; one opening later is a blocked pool, not a wait. */
const OPENS_SOON_SECS = 120n;

/**
 * Seconds from the search's chain clock to one past the soonest open time among its pools
 * that are not open yet and open within OPENS_SOON_SECS; null when there is none (or no clock).
 */
function opensInSeconds(search: PoolSearch): bigint | null {
  const now = search.chainNow;
  if (now === null) return null;
  let soonest: bigint | null = null;
  for (const e of search.pools) {
    if (e.kind !== 'pool') continue;
    const at = e.view.snapshot.pool.openTime;
    if (at > now && at - now <= OPENS_SOON_SECS && (soonest === null || at < soonest)) soonest = at;
  }
  return soonest === null ? null : soonest - now + 1n;
}

/**
 * The home card's way on when a read failed: read again here, or add on the Pools page (/pools),
 * where the LP door opens Add with one coin on this pool (SolanaLpSection, `task=add`).
 */
function OnlyWayOn({ mint, pool, onRetry }: { mint: string; pool: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="lp-only-way-on">
      {onRetry && (
        <button type="button" onClick={onRetry} className="btn-secondary min-h-[44px] px-4 text-[13px]" data-fx-sheen="">
          Read again
        </button>
      )}
      <Link
        to={`/pools?mint=${mint}&task=add&pool=${pool}`}
        className="inline-flex items-center min-h-[44px] px-1 text-[13px] underline underline-offset-4"
        style={{ color: 'var(--color-kyle)' }}
        data-fx-magnet=""
        data-fx-sheen=""
      >
        Add on the Pools page
      </Link>
    </div>
  );
}

function IndexNote({ read }: { read: Extract<PoolSearchRead, { kind: 'ok' }> }) {
  const { index, known, knownState } = read.search;
  const squatted = known.standard.filter((s) => knownState[s.address] === 'pool');
  return (
    <div className="text-white/55 text-[11px] leading-relaxed space-y-1" data-testid="lp-index-note">
      {index.kind === 'ok' ? (
        index.truncated && (
          <p className="text-amber-300/90" data-testid="lp-index-truncated">
            There may be more pools than are listed here.
          </p>
        )
      ) : (
        <p className="text-amber-300/90">Our pool index was not read, so there may be other pools.</p>
      )}
      {squatted.length > 0 && (
        <p>
          Someone has opened a pool at the standard address for fee tier {[...new Set(squatted.map((s) => s.index))].join(' and ')}. Being at that
          address does not make it the right pool: check its price and open time below.
        </p>
      )}
      <FinePrint summary="How pools are listed">
        {index.kind === 'ok' ? (
          <>
            <p>
              Pools are listed from our pool index and each one is then read and checked on chain. SOL pools first, then USDC, then
              BAYLA, the deepest of each first. None of them is
              “the” pool for this token: anyone can open one, at any price.
            </p>
            {index.truncated && (
              <p>
                Our pool index returned its maximum: for each coin, the pools holding the most of it. There may be more pools for this
                token that are not listed here.
              </p>
            )}
          </>
        ) : (
          <p>
            Our pool index could not be read ({index.detail}), so only the addresses we can work out ourselves were checked:
            the launch pool and the public fee tier’s standard address, for each coin a pool can pair with. There may be other pools.
          </p>
        )}
        <p>An empty pool, one nobody holds a share of, is left off when the same pair has a pool with money in it.</p>
      </FinePrint>
    </div>
  );
}
