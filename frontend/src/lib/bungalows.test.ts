import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
// Static, not `await import('viem')` inside the test: the dynamic form times
// out against vitest's 5s default whenever the machine is busy, which made
// this pin — the one guarding the checksum bug that broke four cards — the
// flakiest test in the suite. A pin that cries wolf gets ignored.
import { isAddress } from 'viem';
import { resolve } from 'node:path';
import { NATIVE_ETH_ADDRESS } from './tokenList';
import {
  BUNGALOWS,
  BUNGALOW_COUNT,
  BAYLA_ART,
  BUNGALOW_STORAGE_KEY,
  DEFAULT_BUNGALOW_ID,
  getActiveBungalow,
  getBungalowIdentity,
  hasChosenBungalow,
  setActiveBungalow,
  bungalowArtPool,
  bungalowTradeRoute,
  bungalowScanRoute,
  residentLabelForPool,
  bungalowByAddress,
  poolReadByIsland,
  ISLAND_READ_POOLS,
  LADDER_FUNDING_LINES,
  RETIRED_STAKE_POOLS,
  stakePoolMembersOnly,
  LADDER_MAINNET_PROGRAM,
  ROOM_LADDER_POOLS,
  subscribeActiveBungalow,
  announceActiveBungalow,
} from './bungalows';
import { pageArt } from './artConfig';
import { SITE_URL } from './constants';

// Jungle Bay Island (2026-08-24): the bungalows, each a community token whose
// art pool re-skins every pageArt() background surface, and one open lot. These tests pin:
//  - the registry shape (12 bungalows and one open lot, stable ids, the two live bungalows),
//  - the Bayla pool's integrity (24 real files on disk — a typo'd src here
//    renders as a broken fullscreen background on every page at once),
//  - pageArt()'s swap rules (bungalow pool wins, shared surfaces don't swap,
//    /art-studio overrides are bypassed while a bungalow is active),
//  - resolution order (?bungalow= deep link > persisted choice > default).

afterEach(() => {
  localStorage.removeItem(BUNGALOW_STORAGE_KEY);
  window.history.replaceState({}, '', '/');
});

describe('bungalow registry', () => {
  it('counts 11 bungalows, and the open lot is not one of them', () => {
    // The island: 11 bungalows since 2026-11-14, when the QR room left. Its lot is 'nb1', chain 'tbd'.
    expect(BUNGALOW_COUNT).toBe(11);
    expect(BUNGALOWS.filter((b) => b.chain === 'tbd').map((b) => b.id)).toEqual(['nb1']);
    // Its tile line is the island's lot label ("Lot 12, for the next community"), unnumbered.
    expect(BUNGALOWS.find((b) => b.chain === 'tbd')!.tagline).toBe('For the next community.');
    // The lot keeps its row, tile and art: 12 rows, unique ids.
    expect(BUNGALOWS).toHaveLength(12);
    expect(new Set(BUNGALOWS.map((b) => b.id)).size).toBe(BUNGALOWS.length);
  });

  it('keeps Toweli as the live default and Bayla live on Solana with the pump.fun mint', () => {
    const toweli = BUNGALOWS.find((b) => b.id === DEFAULT_BUNGALOW_ID);
    expect(toweli?.live).toBe(true);
    expect(toweli?.artPool, 'default bungalow uses the classic art system, not a pool').toBeUndefined();

    const bayla = BUNGALOWS.find((b) => b.id === 'bayla');
    expect(bayla?.live).toBe(true);
    expect(bayla?.chain).toBe('solana');
    expect(bayla?.address).toBe('7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump');
    expect(bayla?.artPool).toBe(BAYLA_ART);
  });

  it('every settled resident is live, voiced, and wears its OWN art', () => {
    // Owner call 2026-08-30 was: skins on now, custom art later — live + an
    // honest identity + NO artPool, so pageArt's classic fallback WAS the
    // placeholder. THE DROP LANDED 2026-08-31: the owner delivered a folder
    // per community, so each resident now paints from public/art/<id>/ via
    // the generated manifest. The rails did not move — only the walls, which
    // is exactly the swap the placeholder contract was designed to allow.
    // Only the quiet unmarked slot stays not-live.
    const notLive = BUNGALOWS.filter((x) => !x.live).map((b) => b.id);
    expect(notLive).toEqual(['nb1']);
    for (const b of BUNGALOWS.filter((x) => x.live && x.id !== 'toweli' && x.id !== 'bayla')) {
      expect(b.identity, `${b.id} placeholder skin needs a voice`).toBeTruthy();
      expect(b.identity?.heroTitle).toBe(`${b.symbol}.`);
      // Its own drop, resolved from the real directory. QR was the one live
      // resident without a folder and kept the classic fallback honestly until
      // its drop landed on 2026-09-13 — it now meets the same bar as the rest,
      // so the exception that used to sit here is gone rather than inverted.
      expect(b.artPool?.length, `${b.id} paints from its own drop`).toBeGreaterThan(0);
      for (const piece of b.artPool!) {
        expect(piece.src.startsWith(`/art/${b.id}/`), `${b.id} draws only from its own folder`).toBe(true);
      }
      expect(b.identity?.museVoice, `${b.id} canon voice is the island, never another resident`).toBe('the island');
    }
    for (const b of BUNGALOWS.filter((x) => !x.live)) {
      expect(b.artPool, `${b.id} has no art pool until it goes live`).toBeUndefined();
    }
  });

  it('carries the island canon roster (memetics.wtf SPOTS + SIGNSV2, read 2026-08-24; RIZZ owner-corrected 2026-08-30)', () => {
    // Slug → [chain, address]. Addresses are the painter SIGNS canon verbatim —
    // this test exists so a typo'd or "helpfully fixed" address cannot land.
    // THREE deliberate departures from that 08-24 read: RIZZ, SOY, BRAINLET. The dossier's Base
    // row pointed at a different deployment sharing the exact name+symbol;
    // the owner identified the Solana mint as the island's resident and both
    // were verified on-chain 2026-08-30. Canon is the island's, but a canon
    // entry proven to point at the wrong contract gets corrected, not kept.
    const CANON: Record<string, [string, string | undefined]> = {
      toweli: ['ethereum', '0x420698CFdEDdEa6bc78D59bC17798113ad278F9D'],
      bayla: ['solana', '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump'],
      pepe: ['ethereum', '0x6982508145454ce325ddbe47a25d4ec3d2311933'],
      mfer: ['base', '0xe3086852a4b125803c815a158249ae468a3254ca'],
      bnkr: ['base', '0x22af33fe49fd1fa80c7149773dde5890d3c76f3b'],
      drb: ['base', '0x3ec2156d4c0a9cbdab4a016633b7bcf6a8d68ea2'],
      bobo: ['solana', '4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump'],
      jbm: ['base', '0x3313338fe4bb2a166b81483bfcb2d4a6a1ebba8d'],
      soy: ['solana', '8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump'],
      brainlet: ['solana', '4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump'],
      rizz: ['solana', '5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k'],
      nb1: ['tbd', undefined],
    };
    expect(new Set(BUNGALOWS.map((b) => b.id))).toEqual(new Set(Object.keys(CANON)));
    for (const b of BUNGALOWS) {
      const [chain, address] = CANON[b.id]!;
      expect(b.chain, `${b.id} chain`).toBe(chain);
      expect(b.address, `${b.id} address`).toBe(address);
    }
  });

  it('gives Bayla her token-first identity and the default none', () => {
    const bayla = BUNGALOWS.find((b) => b.id === 'bayla')!;
    expect(bayla.identity?.museLine).toBe('The work is yours. The light is hers.');
    expect(bayla.swapUrl).toContain('jup.ag');
    expect(BUNGALOWS.find((b) => b.id === DEFAULT_BUNGALOW_ID)!.identity).toBeUndefined();
  });

  it('ships the LIVE lighthouse pool address (replacement pool, mainnet 2026-08-30)', () => {
    const bayla = BUNGALOWS.find((b) => b.id === 'bayla')!;
    // Hardcoded fallback — no env var is load-bearing for the live pool.
    // This is the nonce-1 pool that actually weights duration (1.00x → 5.00x).
    // The original (4WCpdeQ2…GXPp) shipped flat and is abandoned.
    expect(bayla.stakePool).toBe('EFWpSpH9rU6jGqpMPpo9VavMdBd64CdodakaJtCXEZ9f');
    expect(bayla.stakePool).not.toBe('4WCpdeQ2pKLNECNDTXepwsdeePZPoNCp9AQqfACNGXPp');
  });
});

describe('Bayla art pool', () => {
  it('holds her whole drop under /art/bayla/, every piece unique', () => {
    // Not pinned to a count: the pool is SCANNED from public/art/bayla/, so a
    // literal here would fail every time the curator adds a piece — the exact
    // brittleness the generated manifest exists to remove. What must hold is
    // that ids and sources stay unique (a duplicate id would make two surfaces
    // fight over one placement) and that every piece comes from her folder.
    expect(BAYLA_ART.length).toBeGreaterThanOrEqual(24);
    expect(new Set(BAYLA_ART.map((p) => p.id)).size).toBe(BAYLA_ART.length);
    expect(new Set(BAYLA_ART.map((p) => p.src)).size).toBe(BAYLA_ART.length);
    for (const p of BAYLA_ART) {
      expect(p.src).toMatch(/^\/art\/bayla\/[^/]+\.(jpe?g|png|webp|avif)$/i);
    }
    // The 2026-08-24 drop is still addressable by its original ids — the
    // curator's saved placements in bungalowArtOverrides.ts key off them.
    for (let i = 1; i <= 24; i += 1) {
      const id = `bayla-${String(i).padStart(2, '0')}`;
      expect(BAYLA_ART.some((p) => p.id === id), `${id} must stay addressable`).toBe(true);
    }
  });

  it('ships every pool file in public/ (a missing file is a broken fullscreen bg)', () => {
    // vitest cwd is frontend/ — jsdom's import.meta.url is http://, so
    // resolve from cwd rather than the module URL.
    const publicDir = resolve(process.cwd(), 'public');
    for (const p of BAYLA_ART) {
      expect(existsSync(resolve(publicDir, `.${p.src}`)), `${p.src} must exist`).toBe(true);
    }
  });
});

describe('pageArt() bungalow swap', () => {
  it('uses the classic system when no bungalow is chosen', () => {
    expect(hasChosenBungalow()).toBe(false);
    expect(getActiveBungalow()).toBeNull();
    expect(pageArt('farm', 0).src).not.toMatch(/^\/art\/bayla\//);
  });

  it('swaps background surfaces to the Bayla pool when Bayla is active', () => {
    setActiveBungalow('bayla');
    expect(pageArt('farm', 0).src).toMatch(/^\/art\/bayla\//);
    // Overridden surfaces swap too — ART_OVERRIDES reference classic ids only.
    expect(pageArt('dashboard', 0).src).toMatch(/^\/art\/bayla\//);
    // Consecutive idx on one page get distinct pieces (same guarantee the
    // classic rotation makes).
    expect(pageArt('farm', 0).src).not.toBe(pageArt('farm', 1).src);
  });

  it('never swaps shared surfaces (nav-logo button, intro loader)', () => {
    setActiveBungalow('bayla');
    expect(bungalowArtPool('nav-logo')).toBeNull();
    expect(bungalowArtPool('loader')).toBeNull();
    expect(pageArt('nav-logo', 0).src).not.toMatch(/^\/art\/bayla\//);
    expect(pageArt('loader', 0).src).not.toMatch(/^\/art\/bayla\//);
  });

  it('treats a non-live or unknown stored id as the classic default', () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'nb1');
    expect(getActiveBungalow()).toBeNull();
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'not-a-bungalow');
    expect(getActiveBungalow()).toBeNull();
    expect(pageArt('farm', 0).src).not.toMatch(/^\/art\/bayla\//);
    // And the flip's other half: a settled resident now RESOLVES (live
    // placeholder skin) — with classic art, since it has no pool.
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'drb');
    expect(getActiveBungalow()?.id).toBe('drb');
    expect(pageArt('farm', 0).src).not.toMatch(/^\/art\/bayla\//);
  });
});

describe('resolution order', () => {
  it('honors ?bungalow= deep links and persists them', () => {
    window.history.replaceState({}, '', '/?bungalow=bayla');
    expect(getActiveBungalow()?.id).toBe('bayla');
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe('bayla');
    // Sticks after the param is gone.
    window.history.replaceState({}, '', '/');
    expect(getActiveBungalow()?.id).toBe('bayla');
  });

  it('ignores deep links to bungalows that are not live', () => {
    window.history.replaceState({}, '', '/?bungalow=nb1');
    expect(getActiveBungalow()).toBeNull();
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBeNull();
    // A settled resident's deep link works since the placeholder-skin flip.
    window.history.replaceState({}, '', '/?bungalow=drb');
    expect(getActiveBungalow()?.id).toBe('drb');
  });

  it('getBungalowIdentity gates token-first surfaces: bayla yes, default and no-choice no', () => {
    expect(getBungalowIdentity()).toBeNull();
    setActiveBungalow('bayla');
    expect(getBungalowIdentity()?.symbol).toBe('BAYLA');
    setActiveBungalow(DEFAULT_BUNGALOW_ID);
    expect(getBungalowIdentity()).toBeNull();
  });

  it('labels dexscreener fallbacks CHART, real swap venues swap, and prefers the in-venue Solana preset', () => {
    const drb = BUNGALOWS.find((b) => b.id === 'drb')!;
    const bobo = BUNGALOWS.find((b) => b.id === 'bobo')!;
    // A Dexscreener token page is an info/chart page — calling it "Trade"
    // hands a courted community a button that trades nothing (JBM/RIZZ had
    // no indexed pair at all on 2026-08-25).
    const drbRoute = bungalowTradeRoute(drb, true);
    expect(drbRoute && 'kind' in drbRoute ? drbRoute.kind : null).toBe('chart');
    const boboVenue = bungalowTradeRoute(bobo, true);
    expect(boboVenue && 'to' in boboVenue ? boboVenue.to : null).toBe(`/solana?out=${bobo.address}`);
    const boboExt = bungalowTradeRoute(bobo, false);
    expect(boboExt && 'kind' in boboExt ? boboExt.kind : null).toBe('swap');
  });

  it('every EVM address in the registry passes viem isAddress (the exact wagmi gate)', () => {
    // SHIPPED BUG, 2026-08-30: four Base lighthouse addresses were hand-typed
    // with INVENTED mixed case. Nothing threw at build or in getAddress() —
    // but viem's isAddress rejects a mixed-case address whose EIP-55 checksum
    // does not verify, so the wagmi read path refused them and FOUR of five
    // Base staking cards silently rendered the "could not be read just now"
    // outage card instead of a live pool. Only the address that happened to
    // be canonical worked, which is why a spot check missed it.
    //
    // The rule this pins is viem's own, verified against the library
    // 2026-08-30: all-lowercase is FINE (no checksum to verify, and most of
    // the island's token addresses arrive that way from canon), canonical
    // mixed case is FINE, and mixed case that fails the checksum is REJECTED.
    // Never hand-type mixed case — derive it with getAddress(addr.toLowerCase()).
    for (const b of BUNGALOWS) {
      for (const [field, value] of [['address', b.address], ['stakePool', b.stakePool]] as const) {
        if (!value || !value.startsWith('0x')) continue;
        expect(
          isAddress(value, { strict: true }),
          `${b.id}.${field} = ${value} fails viem's checksum gate — wagmi will refuse it and the card will show a false outage`,
        ).toBe(true);
      }
    }
  });

  it('pins every deployed lighthouse pool (verified on-chain at deploy time)', () => {
    // The five Base rows are LADDER pools (LighthouseLadder, 7d..4y /
    // 0.4x..4.0x, TOWELI parity) deployed 2026-08-30 and verified on-chain:
    // right token both sides, fee-remittance Safe as notifier, boostFor(7d)
    // == 4000 and boostFor(4y) == 40000, nothing staked, never funded. The
    // no-lock pools they replaced were empty, so nobody was migrated.
    // Deployed via the deploy scripts; each was
    // read back on-chain before landing here: stakingToken == rewardsToken ==
    // the resident's own token, notifier == the Base fee-remittance Safe,
    // real code present. A wrong address here points the staking card at a
    // stranger's contract — the same class of harm the RIZZ pin guards.
    const POOLS: Record<string, string> = {
      // REPINNED 2026-09-05 after the C1 redeploy. The 2026-08-30 pools these
      // replace paid rewards out of other stakers' principal
      // (docs/LIGHTHOUSE_AUDIT_2026_09_01.md, PROVEN by LadderOrderingPoC).
      // Each address below was read back on-chain before landing here:
      // MIN_STAKE() == 100e18 — a function that exists ONLY in the post-fix
      // build, and which the retired six revert on — and rewardsDistribution
      // == the chain's own remittance Safe.
      mfer: '0xeCB3C54488A2A0dF764444f67B2Df6b8Ad4EaDd6',
      bnkr: '0xe6abC8AcA0415aFaC426ec1242BB17afABe8Dbcf',
      drb: '0x0aCB93fcFD5b1950D94064998017a2601b36D7bB',
      jbm: '0x3C339692ec7B3b96ad6F8fbEb5F5202164b44465',
      // Ethereum mainnet — the last lighthouse (redeployed 2026-09-05).
      pepe: '0xBE1905de5FCDe60E13a9F1AfA44BEfdE1C5aaA1D',
      // Solana lighthouses (Streamflow ceremonies, 2026-08-30). Each was read
      // back through the app's OWN SDK path before landing here: the pool's
      // mint matches the resident's corrected contract, and the ladder is the
      // intended 5.00x over 1..365 days (maxWeight 5e9, min 86400, max
      // 31536000) — the shape whose absence forced BAYLA's first pool to be
      // abandoned and rebuilt at a new nonce.
      bobo: 'PkwDYVNxyesAukE9STqRQL9H1pBpXbt1tVbiYVMX96w',
      soy: '5hgUVCWW4fwM7oq3SQyaj5ucVQFa2dQ4YqQc4JqrGXHj',
      brainlet: '2qSZBzjpxKzhJWmyaoN5kP3XQxUikH3SQR5suXuQjkZR',
      rizz: 'BZ1rGCD8G5kXyKkXxmNh2Xf92QLz4PUZitzauMEdxd5c',
    };
    for (const [id, pool] of Object.entries(POOLS)) {
      expect(BUNGALOWS.find((b) => b.id === id)?.stakePool, `${id} lighthouse`).toBe(pool);
    }
    // Bayla keeps her Streamflow (Solana) pool; the rest await their ceremonies.
    expect(BUNGALOWS.find((b) => b.id === 'bayla')?.stakePool).toBeTruthy();
  });

  it('pins each resident to its VERIFIED chain + contract (the RIZZ lesson)', () => {
    // 2026-08-30: the seed dossier put RIZZ on Base at a contract that was a
    // DIFFERENT deployment carrying the identical name+symbol. Nothing in the
    // app could have caught it — a stake pool would have been deployed for a
    // stranger's token. These pairs are the on-chain-verified truth
    // (cast name()/symbol() for EVM, GeckoTerminal + getAccountInfo for Solana).
    const VERIFIED: Record<string, [string, string]> = {
      pepe: ['ethereum', '0x6982508145454ce325ddbe47a25d4ec3d2311933'],
      mfer: ['base', '0xe3086852a4b125803c815a158249ae468a3254ca'],
      bnkr: ['base', '0x22af33fe49fd1fa80c7149773dde5890d3c76f3b'],
      drb: ['base', '0x3ec2156d4c0a9cbdab4a016633b7bcf6a8d68ea2'],
      jbm: ['base', '0x3313338fe4bb2a166b81483bfcb2d4a6a1ebba8d'],
      bobo: ['solana', '4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump'],
      soy: ['solana', '8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump'],
      brainlet: ['solana', '4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump'],
      rizz: ['solana', '5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k'],
    };
    for (const [id, [chain, address]] of Object.entries(VERIFIED)) {
      const b = BUNGALOWS.find((x) => x.id === id)!;
      expect(b.chain, `${id} chain`).toBe(chain);
      expect(b.address, `${id} contract`).toBe(address);
      // A market must live on its token's own chain (eth is GT's slug for ethereum).
      if (b.market) {
        const slug = chain === 'ethereum' ? 'eth' : chain;
        expect(b.market.network, `${id} market must be on its own chain`).toBe(slug);
      }
    }
  });

  it('pins every settled market pool (GeckoTerminal ids, deepest ACTIVE pool, read 2026-08-30)', () => {
    // A wrong pool id draws another token's chart under this ticker with no
    // error anywhere — the exact bug the OHLCV cache-key fix guarded against.
    const MARKETS: Record<string, [string, string]> = {
      pepe: ['eth', '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f'],
      mfer: ['base', '0xb08a99ab559e5456907278727a3b0d968c0a313b'],
      bnkr: ['base', '0xaec085e5a5ce8d96a7bdd3eb3a62445d4f6ce703'],
      drb: ['base', '0x5116773e18a9c7bb03ebb961b38678e45e238923'],
      bobo: ['solana', '31ZmTzEufRDBGKsJ7NicCkEKxtPQgAEMQvdbCuUfE6GX'],
      jbm: ['base', '0xbc6156458bc948cba71dd0be99bfa472bd636331'],
      soy: ['solana', 'H8yiDq5XaNkiT6J3QXDeBVfsFHNaVwTRNicbWZnibexi'],
      brainlet: ['solana', '3whYbw26asxFG5Qh9emHA6Mi6uizvduYg1cVKLQ1eetq'],
      // Solana, not Base: the 08-25 dossier's Base row was a different
      // deployment of the same brainrot name (owner-corrected + on-chain
      // verified 2026-08-30). A wrong-chain row here would have charted —
      // and staked — someone else's token under this ticker.
      rizz: ['solana', 'dgaDYLCP67MqAzt28WAYtE6pYCHUbRMHtWYLniH1DaL'],
    };
    for (const [id, [network, pool]] of Object.entries(MARKETS)) {
      const b = BUNGALOWS.find((x) => x.id === id)!;
      expect(b.market?.network, `${id} market network`).toBe(network);
      expect(b.market?.pool, `${id} market pool`).toBe(pool);
      expect(b.market?.label, `${id} market label`).toBeTruthy();
    }
    // The quiet slot never grows a market.
    expect(BUNGALOWS.find((x) => x.id === 'nb1')!.market).toBeUndefined();
  });

  // The market surfaces read pools from GeckoTerminal, which knows a pool only
  // by address. This is the join back to the island: which of those pools has a
  // resident behind it. Getting it wrong in the permissive direction is the
  // dangerous half — a stranger's pool badged as a bungalow's.
  describe('residentLabelForPool', () => {
    it('names the resident behind a registered pool', () => {
      expect(residentLabelForPool('eth', '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f')).toBe('Pepe');
      expect(residentLabelForPool('solana', '31ZmTzEufRDBGKsJ7NicCkEKxtPQgAEMQvdbCuUfE6GX')).toBe('BOBO');
    });

    it('says nothing about a pool the island does not own', () => {
      // Silence is the honest answer for the other ~million pools GeckoTerminal
      // lists; a fallback label here would badge strangers as residents.
      expect(residentLabelForPool('eth', '0x0000000000000000000000000000000000000001')).toBeNull();
      expect(residentLabelForPool('eth', '')).toBeNull();
    });

    it('matches EVM pools case-insensitively — the same address is written both ways', () => {
      expect(residentLabelForPool('eth', '0xA43FE16908251EE70EF74718545E4FE6C5CCEC9F')).toBe('Pepe');
    });

    it('matches Solana keys EXACTLY, because base58 is case-sensitive', () => {
      // Lowercased, that key is a different, valid-looking, wrong address.
      expect(residentLabelForPool('solana', '31zmtzeufrdbgksj7nicckekxtpqgaemqvdbcuufe6gx')).toBeNull();
    });

    it('does not cross networks: the same string on another chain is another pool', () => {
      expect(residentLabelForPool('base', '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f')).toBeNull();
    });
  });

  it("keeps Bayla's canon voice in the registry (lore + muse pool)", () => {
    // The HomePage lore card and the MuseBubble are registry-driven now; if
    // her canon copy is ever dropped from the registry, both surfaces go
    // silent with no compile error. Pin presence + the load-bearing shape.
    const bayla = BUNGALOWS.find((b) => b.id === 'bayla')!;
    expect(bayla.identity?.lore?.title).toBe('The muse of Jungle Bay Island');
    expect(bayla.identity?.lore?.paragraphs.length).toBe(2);
    expect(bayla.identity?.lore?.links.map((l) => l.href)).toEqual([
      'https://memetics.wtf/',
      'https://memetics.wtf/receipts',
      'https://opensea.io/collection/junglebay',
      'https://x.com/JungleBayAC',
    ]);
    // Mechanism 9 says "Check it." The island's own label, pointing at its ledger.
    expect(bayla.identity?.lore?.links).toContainEqual({
      href: 'https://memetics.wtf/receipts',
      label: 'Check it on the ledger',
    });
    expect(bayla.identity?.museLines?.length).toBe(5);
    expect(bayla.identity?.museVoice).toBe('the muse');
  });

  it('keeps the sitemap in lock-step with the island registry', () => {
    // The rule, not a snapshot: every non-default bungalow WITH an address
    // has its door in the sitemap (the crawlable landing shipped in WO-4);
    // the quiet no-address slot and the venue-default door (whose home is /)
    // stay out. A new resident added to the registry without a sitemap entry
    // fails here instead of silently shipping an unindexed door.
    //
    // THE HOST IS DERIVED, NOT TYPED. This read `https://memetic.fun/${b.id}`,
    // which made a test meant to pin COVERAGE ("every settled door is listed")
    // also pin the ORIGIN — so it enforced the alias host, and re-pointing the
    // sitemap at SITE_URL on 2026-09-09 turned it red for doing the right thing.
    // A literal here is a second declaration of which host is canonical, hiding
    // in a test about something else.
    const xml = readFileSync(resolve(__dirname, '../../public/sitemap.xml'), 'utf-8');
    for (const b of BUNGALOWS) {
      const inMap = xml.includes(`<loc>${SITE_URL}/${b.id}</loc>`);
      if (b.address && b.id !== DEFAULT_BUNGALOW_ID) {
        expect(inMap, `${b.id} settled door missing from sitemap.xml`).toBe(true);
      } else {
        expect(inMap, `${b.id} should not be in sitemap.xml`).toBe(false);
      }
    }
  });

  it('scan routes carry the explicit chain for Base (0x is format-ambiguous) and exist for all island chains', () => {
    const drb = BUNGALOWS.find((b) => b.id === 'drb')!;
    const pepe = BUNGALOWS.find((b) => b.id === 'pepe')!;
    const bayla = BUNGALOWS.find((b) => b.id === 'bayla')!;
    const nb1 = BUNGALOWS.find((b) => b.id === 'nb1')!;
    expect(bungalowScanRoute(drb)).toBe(`/scan?token=${drb.address}&chain=base`);
    expect(bungalowScanRoute(pepe)).toBe(`/scan?token=${pepe.address}`);
    expect(bungalowScanRoute(bayla)).toBe(`/scan?token=${bayla.address}`);
    expect(bungalowScanRoute(nb1)).toBeNull();
  });

  it('ships BAYLA decimals in the registry (verified against the live mint 2026-08-28: Token-2022, 6dp, no transfer fee)', () => {
    expect(BUNGALOWS.find((b) => b.id === 'bayla')!.decimals).toBe(6);
  });

  it('switching back to the default restores classic art everywhere', () => {
    setActiveBungalow('bayla');
    expect(bungalowArtPool('farm')).not.toBeNull();
    setActiveBungalow(DEFAULT_BUNGALOW_ID);
    expect(hasChosenBungalow()).toBe(true);
    // An explicit Toweli choice resolves to the bungalow object (the footer
    // shows its name) but carries no pool — classic art stays in charge.
    expect(getActiveBungalow()?.id).toBe(DEFAULT_BUNGALOW_ID);
    expect(bungalowArtPool('farm')).toBeNull();
  });
});

// ── The room a token belongs to (answer eight, ruling 10) ──────────────
//
// Element O's line names the room a buy happened in, so a wrong match is a
// wrong room in a sentence the buyer is invited to post. Every rule here is
// one the registry already lives by; the finder must not restate any of them
// differently.
describe('bungalowByAddress', () => {
  const PEPE = '0x6982508145454ce325ddbe47a25d4ec3d2311933';
  const BOBO_MINT = '4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump';

  it('finds an EVM room by its own token, however the address is cased', () => {
    expect(bungalowByAddress('ethereum', PEPE)?.id).toBe('pepe');
    expect(bungalowByAddress('ethereum', PEPE.toUpperCase().replace('0X', '0x'))?.id).toBe('pepe');
    expect(bungalowByAddress('ethereum', `  ${PEPE}  `)?.id).toBe('pepe');
  });

  it('finds a Solana room by its mint, and refuses a folded one', () => {
    expect(bungalowByAddress('solana', BOBO_MINT)?.id).toBe('bobo');
    // base58 is case-significant: the lowercased key is a different address
    // that happens to look valid, which is exactly how a wrong room is named.
    expect(bungalowByAddress('solana', BOBO_MINT.toLowerCase())).toBeNull();
  });

  it('will not match a token across chains', () => {
    expect(bungalowByAddress('solana', PEPE)).toBeNull();
    expect(bungalowByAddress('base', PEPE)).toBeNull();
    expect(bungalowByAddress('ethereum', BOBO_MINT)).toBeNull();
  });

  it('cannot match the native pseudo-address, because no room is ETH', () => {
    // A plain ETH buy must never be told it happened in someone's room. The
    // finder needs no special case for that: it falls out of the registry, and
    // THIS is the line that keeps it true. A refusal inside the finder survived
    // its own mutation, because nothing could ever reach it.
    const native = NATIVE_ETH_ADDRESS.trim().toLowerCase();
    for (const b of BUNGALOWS) {
      expect(b.address?.trim().toLowerCase(), `${b.id} carries the native pseudo-address`).not.toBe(native);
    }
    expect(bungalowByAddress('ethereum', NATIVE_ETH_ADDRESS)).toBeNull();
  });

  it('answers null for nothing, and for a room with no address on file', () => {
    expect(bungalowByAddress('ethereum', '')).toBeNull();
    expect(bungalowByAddress('ethereum', '   ')).toBeNull();
    // The quiet slot and any 'tbd' row carry no address; none can be matched.
    for (const b of BUNGALOWS.filter((x) => !x.address)) {
      expect(bungalowByAddress(b.chain, 'anything')).toBeNull();
    }
  });
});

describe('read by the island, per pool', () => {
  const LADDER = 'Bq6jovnQhayMjr5RqsezGMxgmF5851mqFAhX6LrsXTXV';
  const LIGHTHOUSE = 'EFWpSpH9rU6jGqpMPpo9VavMdBd64CdodakaJtCXEZ9f';

  it('reads yes for the lock ladder and the BAYLA lighthouse pool', () => {
    expect(poolReadByIsland('solana', LADDER)).toBe(true);
    expect(poolReadByIsland('solana', LIGHTHOUSE)).toBe(true);
    expect(poolReadByIsland('solana', `  ${LADDER}  `)).toBe(true);
  });

  it('reads no for every other staking pool the registry carries', () => {
    const no = ['pepe', 'mfer', 'bnkr', 'drb', 'jbm', 'bobo', 'soy', 'brainlet', 'rizz'];
    for (const id of no) {
      const b = BUNGALOWS.find((x) => x.id === id)!;
      expect(b.stakePool, `${id} carries a pool`).toBeTruthy();
      expect(poolReadByIsland(b.chain, b.stakePool), id).toBe(false);
    }
    expect(BUNGALOWS.filter((b) => poolReadByIsland(b.chain, b.stakePool)).map((b) => b.id)).toEqual(['bayla']);
  });

  it('compares exactly on Solana, case-blind on EVM, and never across chains', () => {
    expect(poolReadByIsland('solana', LADDER.toLowerCase())).toBe(false);
    expect(poolReadByIsland('base', LIGHTHOUSE)).toBe(false);
    const evm = [{ chain: 'base' as const, pool: '0x55B72f09d31f43834bf7Eba42f53a419a716F554' }];
    expect(poolReadByIsland('base', '0x55b72f09d31f43834bf7eba42f53a419a716f554', evm)).toBe(true);
    expect(poolReadByIsland('ethereum', '0x55B72f09d31f43834bf7Eba42f53a419a716F554', evm)).toBe(false);
  });

  it('reads no for a pool that is not there', () => {
    expect(poolReadByIsland('solana', undefined)).toBe(false);
    expect(poolReadByIsland('solana', '')).toBe(false);
    expect(poolReadByIsland('solana', '   ')).toBe(false);
  });

  it('lists only pools the venue ships (a typo here would read no on a read pool)', () => {
    const registry = JSON.parse(readFileSync(resolve(__dirname, '../../scripts/addresses.json'), 'utf-8')) as {
      solana: { id: string; address: string }[];
    };
    const shipped = new Set([
      registry.solana.find((e) => e.id === 'bayla-ladder-pool')!.address,
      ...BUNGALOWS.filter((b) => b.chain === 'solana' && b.stakePool).map((b) => b.stakePool!),
    ]);
    expect(ISLAND_READ_POOLS.length).toBeGreaterThan(0);
    for (const r of ISLAND_READ_POOLS) expect(shipped.has(r.pool), r.pool).toBe(true);
  });
});

// Answer sixteen, ruling 6: the ladder card's one line about where its rewards came from.
// One pool, one source: its only key is the lock ladder's entry on the island read list.
describe('the ladder line, keyed by pool address', () => {
  it('has one key, the ladder entry of ISLAND_READ_POOLS (the pool addresses.json ships)', () => {
    const registry = JSON.parse(readFileSync(resolve(__dirname, '../../scripts/addresses.json'), 'utf-8')) as {
      solana: { id: string; address: string }[];
    };
    const ladder = registry.solana.find((e) => e.id === 'bayla-ladder-pool')!.address;
    const entry = ISLAND_READ_POOLS.find((r) => r.chain === 'solana' && r.pool === ladder);
    expect(entry, 'the lock ladder is on the island read list').toBeTruthy();
    expect([...LADDER_FUNDING_LINES.keys()]).toEqual([entry!.pool]);
  });

  it('carries the ruling word for word, with no em dash', () => {
    expect([...LADDER_FUNDING_LINES.values()]).toEqual([
      "2,000,000 of this ladder's rewards came from the island's Workshop on 2026-09-24.",
    ]);
    for (const line of LADDER_FUNDING_LINES.values()) expect(line).not.toContain('—');
  });
});

// Owner, 2026-09-21: a Streamflow pool closed in favour of the ladder is shown only to
// the wallets still staked in it. Every UI surface that names the pool asks this one
// predicate, so they cannot drift into gating it differently.
describe('stakePoolMembersOnly', () => {
  const CLOSED = { chain: 'solana', stakePool: 'POOL', ladderPool: 'LADDER', depositsClosed: true as const };

  it('is true for a closed Solana Streamflow pool with a ladder beside it', () => {
    expect(stakePoolMembersOnly(CLOSED)).toBe(true);
  });

  it.each([
    ['still open', { ...CLOSED, depositsClosed: undefined }],
    ['no ladder: hiding it would leave no pool at all', { ...CLOSED, ladderPool: undefined }],
    ['an empty ladder env', { ...CLOSED, ladderPool: '' }],
    ['no Streamflow pool', { ...CLOSED, stakePool: undefined }],
    ['not Solana', { ...CLOSED, chain: 'base' }],
  ])('is false when %s', (_label, b) => {
    expect(stakePoolMembersOnly(b)).toBe(false);
  });

  it('flips BAYLA once its ladder env is set, and the four rooms once the build is on the mainnet program', () => {
    // vitest loads a developer's .env, so the expectation follows the env as read.
    const has = (id: string) => Boolean(BUNGALOWS.find((b) => b.id === id)!.ladderPool);
    const asRead = BUNGALOWS.filter((b) => stakePoolMembersOnly(b)).map((b) => b.id);
    expect(asRead).toEqual(['bayla', ...Object.keys(ROOM_LADDER_POOLS)].filter(has));
    const flipped = BUNGALOWS.filter((b) => stakePoolMembersOnly({ ...b, ladderPool: 'LADDER' })).map((b) => b.id);
    expect(flipped).toEqual(['bayla', ...Object.keys(ROOM_LADDER_POOLS).filter(has)]);
  });

  it('leaves the machine surfaces alone: the pool is not moved to the retired list', () => {
    // RETIRED_STAKE_POOLS means "no card reads them"; the claim strip still reads EFWp.
    const bayla = BUNGALOWS.find((b) => b.id === 'bayla')!;
    expect(RETIRED_STAKE_POOLS.map((r) => r.pool)).not.toContain(bayla.stakePool);
    expect(ISLAND_READ_POOLS.map((r) => r.pool)).toContain(bayla.stakePool);
  });
});

// Owner, 2026-10-31: "the sol staking pools we have for other bungalows on sol ... should be
// exactly like what we are proposing for bayla". Each room gets a pool on the same program.
describe('the Solana rooms on the ladder program', () => {
  const FOUR = ['bobo', 'soy', 'brainlet', 'rizz'] as const;
  const load = async (program: string) => {
    vi.resetModules();
    vi.stubEnv('VITE_BAYLA_LADDER_PROGRAM', program);
    return import('./bungalows');
  };
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('mounts all four on the mainnet program, each Streamflow pool closed and shown only to its members', async () => {
    const m = await load(LADDER_MAINNET_PROGRAM);
    for (const id of FOUR) {
      const b = m.BUNGALOWS.find((x) => x.id === id)!;
      expect(b.ladderPool, id).toBe(ROOM_LADDER_POOLS[id]);
      expect(b.depositsClosed, id).toBe(true);
      expect(b.stakePool, `${id} keeps its Streamflow pool for the stakers in it`).toBeTruthy();
      expect(m.stakePoolMembersOnly(b), id).toBe(true);
    }
    expect(m.ladderRooms().map((b) => b.id).filter((id) => id !== 'bayla')).toEqual([...FOUR]);
  }, 30_000);

  it.each([
    ['no program', ''],
    ['another program (devnet, a test build)', 'LadrProg1111111111111111111111111111111111'],
  ])('mounts none of the four with %s, and keeps every stake form open', async (_label, program) => {
    const m = await load(program);
    for (const id of FOUR) {
      const b = m.BUNGALOWS.find((x) => x.id === id)!;
      expect(b.ladderPool, id).toBeUndefined();
      expect(b.depositsClosed, id).toBeUndefined();
    }
    expect(m.ladderRooms().map((b) => b.id).filter((id) => FOUR.includes(id as (typeof FOUR)[number]))).toEqual([]);
  }, 30_000);

  // Owner, 2026-12-17: btrumpet stakes "same like bayla" on its own Earn page, Call to Arms. A pool of
  // the venue, never an island room: the island's canon (BUNGALOWS) and every island surface stay as they were.
  it('lists the venue pool (Call to Arms) on the mainnet program, after the rooms, and never as a room', async () => {
    const m = await load(LADDER_MAINNET_PROGRAM);
    expect(m.VENUE_LADDERS.map((v) => [v.id, v.title, v.symbol, v.address, v.ladderPool])).toEqual([
      ['call-to-arms', 'Call to Arms', 'btrumpet', '5EXxJQ7cM7UmHiLbHWicT66RTtfM8AMqq4J3ibuhpump', m.VENUE_LADDER_POOLS['call-to-arms']],
      // Owner, 2026-12-18: "lets build out a call to arms for bigbrain as well".
      ['big-brain', 'Call to Arms', 'BIG BRAIN', 'J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump', m.VENUE_LADDER_POOLS['big-brain']],
    ]);
    expect(m.BUNGALOWS.some((b) => b.id === 'big-brain' || b.address === 'J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump'), 'not in the island canon').toBe(false);
    expect(m.BUNGALOWS.some((b) => b.id === 'call-to-arms'), 'not in the island canon').toBe(false);
    expect(m.ladderRooms().some((b) => b.id === 'call-to-arms'), 'not an island room').toBe(false);
    expect(m.stakingLadders().map((b) => b.id)).toEqual([...m.ladderRooms().map((b) => b.id), 'call-to-arms', 'big-brain']);
    expect(m.venueLadderById('call-to-arms')?.title).toBe('Call to Arms');
    expect(m.venueLadderById('bayla'), "a room's id is never a venue pool").toBeUndefined();
  }, 30_000);

  it.each([
    ['no program', ''],
    ['another program (devnet, a test build)', 'LadrProg1111111111111111111111111111111111'],
  ])('lists no venue pool with %s', async (_label, program) => {
    const m = await load(program);
    expect(m.VENUE_LADDERS).toEqual([]);
    expect(m.venueLadderById('call-to-arms')).toBeUndefined();
    expect(m.venueLadderById('big-brain')).toBeUndefined();
    expect(m.stakingLadders().map((b) => b.id)).toEqual(m.ladderRooms().map((b) => b.id));
  }, 30_000);
});

// The skin is state: a write is render-safe and silent, and the announce is
// what tells subscribers (useActiveBungalowId) to read it again.
describe('the skin store', () => {
  it('setActiveBungalow writes without calling subscribers, so a door may write during render', () => {
    const heard = vi.fn();
    const off = subscribeActiveBungalow(heard);
    try {
      setActiveBungalow('bayla');
      expect(getActiveBungalow()?.id).toBe('bayla');
      expect(heard).not.toHaveBeenCalled();
    } finally {
      off();
    }
  });

  it('announceActiveBungalow calls each subscriber once', () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = subscribeActiveBungalow(a);
    const offB = subscribeActiveBungalow(b);
    try {
      announceActiveBungalow();
      expect(a).toHaveBeenCalledTimes(1);
      expect(b).toHaveBeenCalledTimes(1);
    } finally {
      offA();
      offB();
    }
  });

  it('an unsubscribed listener hears nothing more', () => {
    const heard = vi.fn();
    const off = subscribeActiveBungalow(heard);
    off();
    announceActiveBungalow();
    expect(heard).not.toHaveBeenCalled();
  });

  it('a listener that unsubscribes during an announce does not stop the others', () => {
    const later = vi.fn();
    const offFirst = subscribeActiveBungalow(() => offFirst());
    const offLater = subscribeActiveBungalow(later);
    try {
      announceActiveBungalow();
      expect(later).toHaveBeenCalledTimes(1);
    } finally {
      offLater();
    }
  });
});
