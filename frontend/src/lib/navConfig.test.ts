import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  BAR_NAV,
  DRAWER_SECTIONS,
  DRAWER_LINKS,
  DASHBOARD_NAV,
  NUMBERS_TABS,
  ALL_NAV,
  MORE_NAV,
  NAV_SECTIONS,
  POOLS_SECTION,
  EARN_SECTION,
  NFT_FINANCE_LIVE,
  tradeRoute,
  earnRoute,
  poolsRoute,
  islandRoute,
  litWord,
  INDEX_GROUPS,
  INDEX_PAGES,
  indexName,
  ISLAND_SECTION,
  MENU_PARKED,
  menuItems,
} from './navConfig';
import { readFileSync } from 'node:fs';
import { BUNGALOWS } from './bungalows';
import { opensSheet, readSheet } from './sheet';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isIndexerConfigured } from './indexer/client';
import { loadLocalRules } from './alerts/ruleStore';
import { evaluableRuleKinds } from './alerts/sources';
import { PAYMENT_LINK_CHAIN_IDS } from './commerce/settleTokens';
import { deployedCurveChains } from './launcher/curveChains';
// The route table (src/test/a11yRouteCoverage.test.ts holds it equal to App.tsx): the
// answer to "is this path routed at all".
import { ROUTES } from '../../e2e/fixtures/routes';
import { VENUE_CHAINS, tabServes } from './sectionChains';
import { rangePoolsVisible } from './solana/clmm/programId';

// The bar is five words at every width: Island, Swap, Add, Earn, Launch (owner, 2026-10-03, the
// island's venue review item 1; on 2026-10-18 Heat and Rooms became the one word Island; build 2
// of the outside review, 2026-11-01: Solana first, and Pools came up from the drawer as Add).
// Check is the drawer's row. Every section is still one tabbed page; the bar and the drawer only
// decide where its row is.

describe('the bar', () => {
  it('reads Island · Swap · Add · Earn · Launch, and nothing else', () => {
    expect(BAR_NAV.map((w) => w.label)).toEqual(['Island', 'Swap', 'Add', 'Earn', 'Launch']);
    for (const dead of ['Heat', 'Rooms', 'Pools', 'Check', 'Lock', 'Yield', 'Farm', 'Trade', 'More', 'Dashboard']) {
      expect(BAR_NAV.map((w) => w.label), `${dead} came back to the bar`).not.toContain(dead);
    }
  });

  it('opens a routed page with every word', () => {
    const routed = new Set(ROUTES.map((r) => r.path));
    for (const w of BAR_NAV) {
      expect(w.to.startsWith('/'), w.label).toBe(true);
      // A sheet's address is the page it rises over, with ?sheet= on it (lib/sheet.ts).
      expect(routed, `${w.label} opens ${w.to}, which no route draws`).toContain(w.to.split(/[?#]/)[0]);
    }
  });

  it('opens Island on the home, where the read field and the hall of doors are', () => {
    expect(BAR_NAV.find((w) => w.label === 'Island')?.to).toBe('/');
    // The word is the Island section's own heading, so that section is on the bar, once.
    expect(BAR_NAV[0]?.label).toBe(ISLAND_SECTION.heading);
  });

  it('points Swap, Add, Earn and Launch at a tab of their own section', () => {
    // Add is the Pools section's word on the bar.
    for (const [label, heading] of [['Swap', 'Swap'], ['Add', 'Pools'], ['Earn', 'Earn'], ['Launch', 'Launch']] as const) {
      const word = BAR_NAV.find((w) => w.label === label)!;
      const section = NAV_SECTIONS.find((s) => s.heading === heading);
      expect(section, `no ${heading} section`).toBeDefined();
      // With no room, Swap raises the Buy sheet over the home (answer twenty-seven): a sheet, not a strip's page.
      // Its section's own word, in the menu's index, still opens a tab of the strip.
      const to = label === 'Swap' && opensSheet(word.to) ? section!.primaryTo! : word.to;
      expect(section!.items.map((i) => i.to), `${label} opens a page whose strip lights nothing`).toContain(to);
    }
    expect(BAR_NAV.find((w) => w.label === 'Earn')?.to, 'Earn opens the list of every pool').toBe('/earn');
  });

  it('keeps Dashboard off the bar: it is a drawer row, once a wallet connects', () => {
    expect(BAR_NAV.map((w) => w.to)).not.toContain('/dashboard');
    expect(DASHBOARD_NAV.to).toBe('/dashboard');
    expect(ALL_NAV.map((n) => n.to)).toContain('/dashboard');
  });
});

describe('which word is lit', () => {
  const at = (path: string, hash = '') => litWord(path, hash)?.label ?? null;

  it.each([
    ['/', '', 'Island'],
    ['/', '#hall', 'Island'],
    ['/bayla', '', 'Island'],
    ['/pepe', '', 'Island'],
    ['/towelie', '', 'Island'],
    ['/nb1', '', 'Island'],
    // The island's own pages, which the drawer's Island row owned until 2026-10-18.
    ['/island', '', 'Island'],
    ['/gallery', '', 'Island'],
    ['/city', '', 'Island'],
    ['/community', '', 'Island'],
    ['/tokenomics', '', 'Island'],
    ['/earn', '', 'Earn'],
    ['/earn/bayla', '', 'Earn'],
    ['/nft-finance', '', 'Earn'],
    ['/checkout', '', 'Earn'],
    ['/launch', '', 'Launch'],
    ['/curve-launch', '', 'Launch'],
    ['/launch-simulator', '', 'Launch'],
    ['/swap', '', 'Swap'],
    ['/solana', '', 'Swap'],
    ['/pools', '', 'Add'],
    ['/liquidity', '', 'Add'],
    ['/zap', '', 'Add'],
  ])('%s%s lights %s', (path, hash, word) => {
    expect(at(path, hash)).toBe(word);
  });

  it.each(['/trust', '/scan', '/history', '/lore', '/changelog', '/dashboard', '/start'])(
    'lights no bar word on %s, a page the drawer or the footer opens',
    (path) => {
      expect(at(path)).toBeNull();
    },
  );

  it('never lights two words on one routed page', () => {
    for (const r of ROUTES) {
      if (r.path.includes(':') || r.path === '/*') continue;
      for (const hash of ['', '#hall']) {
        const lit = BAR_NAV.filter((w) => w.lit(r.path, hash)).map((w) => w.label);
        expect(lit.length, `${r.path}${hash} lights ${lit.join(' and ')}`).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('the drawer', () => {
  // Owner, 2026-11-10: Check left the menu ("hide it all"); its pages open by their address.
  it('carries no section row, and the bar carries every section but Check', () => {
    expect(DRAWER_SECTIONS).toEqual([]);
    for (const s of NAV_SECTIONS) {
      // On the bar is a word that owns the section's landing tab (Pools' word is Add).
      const onBar = BAR_NAV.filter((w) => w.lit(s.hub, '')).length;
      const places = onBar + (DRAWER_SECTIONS.includes(s) ? 1 : 0);
      const want = s.heading === 'Check' ? 0 : 1;
      expect(places, `the ${s.heading} section is in ${places} places; it belongs in ${want}`).toBe(want);
    }
  });

  // Owner, 2026-10-03: "pools land on solana lp"; 2026-10-24: "remove solana lp keep venue amm",
  // the same LP section, so its word lands there. Build 2 (2026-11-01) moved that word from the
  // drawer to the bar, third, as Add.
  it("lands Add, the Pools word on the bar, on Solana's Add / Remove tab, and keeps the strip in its order", () => {
    expect(POOLS_SECTION.hub).toBe('/liquidity');
    expect(POOLS_SECTION.primaryTo).toBe('/pools');
    const add = BAR_NAV.find((w) => w.label === 'Add');
    expect(add, 'Pools is on the bar as Add, the third word').toBe(BAR_NAV[2]);
    expect(add?.to).toBe('/pools');
    expect(POOLS_SECTION.items.map((i) => [i.to, i.tabLabel ?? i.label])).toEqual([
      ['/liquidity', 'Add / Remove'],
      ['/pools', 'Add / Remove'],
      ['/range-pools', 'Range'],
      // Our own Uniswap V3 pools on HyperEVM, shown since the venue was deployed (2026-11-25).
      ['/hyperevm-pools', 'HyperEVM'],
      ['/zap', 'Zap'],
    ]);
  });

  // Owner, 2026-10-24: Venue AMM "left of" Range; its tab is named Add / Remove since 2026-11-11.
  it("puts Solana's Add / Remove left of Range once range pools are shown, and has no Solana LP tab", async () => {
    vi.resetModules();
    vi.doMock('./solana/clmm/programId', async (importOriginal) => ({
      ...(await importOriginal<typeof import('./solana/clmm/programId')>()),
      rangePoolsVisible: () => true,
    }));
    try {
      const { POOLS_SECTION: withRange } = await import('./navConfig');
      expect(withRange.items.map((i) => i.tabLabel ?? i.label)).toEqual(['Add / Remove', 'Add / Remove', 'Range', 'HyperEVM', 'Zap']);
      expect(withRange.items.some((i) => i.to === '/solana-lp')).toBe(false);
    } finally {
      vi.doUnmock('./solana/clmm/programId');
      vi.resetModules();
    }
  });

  it('keeps the detection tools together under Check, off the menu', () => {
    const check = NAV_SECTIONS.find((sec) => sec.heading === 'Check');
    expect(DRAWER_SECTIONS).not.toContain(check);
    const paths = check!.items.map((i) => i.to);
    for (const p of paths) expect(INDEX_PAGES.map((i) => i.to), p).not.toContain(p);
    for (const p of ['/trust', '/scan', '/deployer', '/exposure']) expect(paths).toContain(p);
    expect(NAV_SECTIONS.map((sec) => sec.heading)).not.toContain('Trust & Safety');
  });

  // The footer dropped them on 2026-10-15; each still opens from one tap in the drawer.
  it('carries the records and the developer API the footer no longer lists', () => {
    expect(DRAWER_LINKS.map((l) => [l.to, l.label])).toEqual([
      ['/changelog', 'Changelog'],
      ['/contracts', 'Contracts'],
      ['/developers', 'Developer API'],
    ]);
  });
});

describe('navConfig', () => {
  // Three of NFT finance's relaunch addresses are real, so the address-derived gate is
  // true on its own; zeroing them must fail here.
  it('lists NFT Finance on the strength of its OWN addresses', () => {
    expect(
      NFT_FINANCE_LIVE,
      'an nft-finance address must be deployed in constants.ts for this entry to be honest',
    ).toBe(true);
    expect(MORE_NAV.map((n) => n.to)).toContain('/nft-finance');
    expect(ALL_NAV.find((n) => n.to === '/nft-finance')?.label).toBe('Borrow on NFTs');
  });

  it('lists Community', () => {
    expect(MORE_NAV.map((n) => n.to)).toContain('/community');
  });

  // Owner, 2026-10-15: the points program and the trading competitions are deleted. No bar,
  // drawer, strip or lobby lists either: an entry is gone, or off until its page is removed.
  it('lists neither the points board nor the competitions', () => {
    const shown = ALL_NAV.filter((n) => !n.soon);
    for (const path of ['/leaderboard', '/competitions']) {
      expect(shown.map((n) => n.to), path).not.toContain(path);
    }
    for (const label of ['Venue Score', 'Points', 'Competitions']) {
      expect(shown.map((n) => n.label), label).not.toContain(label);
    }
  });

  // Owner, 2026-10-24: the Nakamigos marketplace leaves the nav (and the home and the
  // venue's metadata). Owner, 2026-11-12: back in the menu, "the marketplace isnt visible lets
  // add that to the remote". The menu only: the island lobby, whose doors are the Island
  // section's items, still has no Marketplace door.
  it('lists the Nakamigos marketplace once, in the menu, and gives the island lobby no door to it', () => {
    expect(ALL_NAV.filter((n) => n.to === '/nakamigos')).toEqual([{ to: '/nakamigos', label: 'Marketplace' }]);
    const island = NAV_SECTIONS.find((sec) => sec.heading === 'Island');
    expect(island?.items.map((i) => i.to)).not.toContain('/nakamigos');
  });

  it('no duplicate paths in ALL_NAV', () => {
    const paths = ALL_NAV.map((n) => n.to);
    expect(new Set(paths).size).toBe(paths.length);
  });

  // The Meteora DBC rail graduated into a pool this protocol does not own (retired 2026-08-23).
  it('does not offer the retired /solana-launch rail', () => {
    expect(ALL_NAV.find((n) => n.to === '/solana-launch')).toBeUndefined();
  });

  // /curve-launch is off whenever launching and trading cannot load (curveWriteFlag.ts). In a
  // production build only the committed constant decides, and it is off by the owner's decision
  // (2026-10-02). Off means the strip does not list it (RouteTabs.tsx); the page still opens.
  it('marks /curve-launch off in a production build while launching is off', async () => {
    expect(ALL_NAV.find((n) => n.to === '/curve-launch'), '/curve-launch missing from nav').toBeTruthy();
    vi.stubEnv('DEV', false);
    vi.stubEnv('MODE', 'production');
    vi.stubEnv('VITE_SOLANA_CURVE_WRITES', '1');
    vi.resetModules();
    const prod = await import('./navConfig');
    expect(prod.ALL_NAV.find((n) => n.to === '/curve-launch')?.soon).toBe(true);

    vi.stubEnv('DEV', true);
    vi.stubEnv('MODE', 'development');
    vi.resetModules();
    const dev = await import('./navConfig');
    expect(dev.ALL_NAV.find((n) => n.to === '/curve-launch')?.soon).toBe(false);
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('marks /curve-launch off again the moment the write path cannot load', async () => {
    vi.resetModules();
    vi.doMock('./launcher/solana/curveWriteFlag', () => ({ isCurveWriteEnabled: () => false }));
    try {
      const off = await import('./navConfig');
      expect(off.ALL_NAV.find((n) => n.to === '/curve-launch')?.soon).toBe(true);
    } finally {
      vi.doUnmock('./launcher/solana/curveWriteFlag');
      vi.resetModules();
    }
  });

  // Its rule kinds watch what the detection tools read on demand; the store is browser-local.
  it('lists /alerts under Check, on because the store is server-free', () => {
    const trust = NAV_SECTIONS.find((sec) => sec.heading === 'Check');
    expect(trust?.items.map((i) => i.to)).toContain('/alerts');
    const entry = ALL_NAV.find((n) => n.to === '/alerts');
    expect(entry?.label).toBe('Alerts');
    expect(entry?.soon, 'a store that needs nothing must not read as off').toBeFalsy();
  });

  // The precondition for the entry above. Read from this file's own URL: a guard that reads
  // nothing passes forever, so the read is proved before the contents are judged.
  it('the alert rule store reaches no network, in source and at runtime', () => {
    const storePath = join(dirname(fileURLToPath(import.meta.url)), 'alerts', 'ruleStore.ts');
    const source = readFileSync(storePath, 'utf8');
    expect(source.length, 'the rule store source could not be read').toBeGreaterThan(500);
    expect(source, 'not the module this guard thinks it is').toContain('loadLocalRules');
    expect(source.includes('fetch('), 'a browser-local store must not fetch').toBe(false);
    expect(source, 'rulesClient is the SERVER store; the local one must not use it').not.toContain('./rulesClient');
    vi.stubGlobal('fetch', () => {
      throw new Error('the rule store must not make a request');
    });
    try {
      expect(loadLocalRules()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('at least one alert rule kind is readable with no indexer configured', () => {
    expect(evaluableRuleKinds().length).toBeGreaterThan(0);
  });

  // The invoice is a merchant-signed document in the URL fragment, so a link can be minted and
  // paid in the browser. The settle-token table is the precondition, asserted first.
  it('lists /checkout once, on because a link can be minted and paid here', () => {
    const sections = NAV_SECTIONS.filter((sec) => sec.items.some((i) => i.to === '/checkout'));
    expect(sections, '/checkout must be listed in exactly one section').toHaveLength(1);
    const entry = ALL_NAV.find((n) => n.to === '/checkout');
    expect(entry?.label).toBe('Checkout');
    expect(
      PAYMENT_LINK_CHAIN_IDS,
      'no served chain has a verified settlement asset, so nothing can be minted or paid',
    ).toContain(1);
    expect(entry?.soon, 'a checkout that can mint and pay a link must not read as off').toBe(false);
  });

  // /tax reads Ethereum history through /api/etherscan, which ships with every deployment, so
  // it is on whatever the indexer does. A personal accounting page, never a detection tool.
  it('keeps /tax on: its rail ships with the deployment, and the key is disclosed on the page', () => {
    const entry = NUMBERS_TABS.find((n) => n.to === '/tax');
    expect(entry?.label).toBe('Tax Reports');
    expect(entry?.soon, 'the explorer rail ships with every deployment').toBe(false);
    expect(isIndexerConfigured()).toBe(false);
    const check = NAV_SECTIONS.find((sec) => sec.heading === 'Check');
    expect(check?.items.map((i) => i.to)).not.toContain('/tax');
  });

  // StatsPage hosts all three numbers tabs and lands on items[0]; one entry opens it (a lobby
  // door, and a link in the menu's More list).
  it('opens the three numbers tabs from ONE Island entry, and keeps them in step', () => {
    const island = NAV_SECTIONS.find((sec) => sec.heading === 'Island');
    const row = island?.items.find((i) => i.to === '/tokenomics');
    expect(row?.label, 'the operator asked "stats about what?": name the subject').toBe('Treasury & numbers');
    expect(NUMBERS_TABS[0]?.to, 'StatsPage lands on items[0]').toBe('/tokenomics');
    expect(NUMBERS_TABS.map((n) => n.to)).toEqual(['/tokenomics', '/treasury', '/tax']);
    for (const p of ['/treasury', '/tax']) {
      expect(MORE_NAV.map((n) => n.to), p + ' is listed as well as being a tab').not.toContain(p);
    }
  });

  // SectionHost lands on items[0]: a hub anywhere else opens a tab the visitor did not press.
  it('opens every section on its own first tab', () => {
    expect(NAV_SECTIONS.map((sec) => sec.heading)).toEqual(['Swap', 'Pools', 'Island', 'Launch', 'Earn', 'Check']);
    for (const s of NAV_SECTIONS) {
      expect(s.hub, s.heading + ' hub must be its own first item').toBe(s.items[0]?.to);
      const to = s.primaryTo ?? s.hub;
      expect(s.items.map((i) => i.to), s.heading + ' points outside itself').toContain(to);
    }
  });

  // Per network, because a strip shows one network's tabs (useSectionChain): Pools has an
  // Add / Remove on Solana (/pools) and one on the EVM networks (/liquidity), never both at once.
  it('gives every section a tab strip that fits and has no two tabs alike on any one network', () => {
    for (const s of NAV_SECTIONS) {
      const shown = s.items.map((i) => i.tabLabel ?? i.label);
      for (const t of shown) {
        expect(t.length, `"${t}" is too long for a tab in the ${s.heading} strip`).toBeLessThanOrEqual(20);
        expect(t.length).toBeGreaterThan(0);
      }
      for (const c of VENUE_CHAINS) {
        const onChain = s.items.filter((i) => tabServes(i.to, c.id)).map((i) => i.tabLabel ?? i.label);
        expect(new Set(onChain).size, `duplicate tab labels in the ${s.heading} strip on ${c.name}`).toBe(onChain.length);
      }
    }
  });

  // `tabLabel` is a strip shorthand; `label` is the canonical name e2e specs pin.
  it('never lets a tabLabel replace the canonical label', () => {
    for (const item of MORE_NAV) {
      expect(item.label.length, `${item.to} has no canonical label`).toBeGreaterThan(0);
      if (item.tabLabel !== undefined) {
        expect(item.tabLabel, `${item.to}'s tabLabel just restates its label`).not.toBe(item.label);
      }
    }
  });

  // A phone or iPad shows `compactTabLabel` (RouteTabs.tsx): shorter, and unique in its strip on
  // each network (the strip shows one network's tabs, as the full-label test above says).
  it('shortens the Copy Trading tab to CT, and keeps every compact tab label a shorthand', () => {
    const copy = NAV_SECTIONS.find((s) => s.heading === 'Earn')?.items.find((i) => i.to === '/copy-trading');
    expect(copy?.label, 'the canonical name stays Copy Trading').toBe('Copy Trading');
    expect(copy?.compactTabLabel).toBe('CT');
    for (const s of [...NAV_SECTIONS, { heading: 'Numbers', items: NUMBERS_TABS }]) {
      for (const i of s.items) {
        if (i.compactTabLabel === undefined) continue;
        const full = i.tabLabel ?? i.label;
        expect(i.compactTabLabel.trim().length, `${i.to} has an empty compact label`).toBeGreaterThan(0);
        expect(i.compactTabLabel.length, `${i.to}'s compact label is no shorter than "${full}"`).toBeLessThan(full.length);
      }
      for (const c of VENUE_CHAINS) {
        const compact = s.items.filter((i) => tabServes(i.to, c.id)).map((i) => i.compactTabLabel ?? i.tabLabel ?? i.label);
        expect(new Set(compact).size, `duplicate compact tab labels in the ${s.heading} strip on ${c.name}`).toBe(compact.length);
      }
    }
  });

  // The curve is live on Base and Robinhood Chain as well as mainnet; "(EVM)" is not what anyone
  // hunting for the Robinhood launcher types. Preconditions first, so a removed deploy names itself.
  it('names no chain for the curve while its launch switch is off, and is left out (answer twenty-six)', () => {
    const chains = deployedCurveChains();
    expect(chains.map((c) => c.chainId), 'the curve must still be deployed on Robinhood Chain (4663)').toContain(4663);
    expect(chains.length, 'a single-chain rail has nothing to enumerate').toBeGreaterThan(1);
    const entry = ALL_NAV.find((n) => n.to === '/eth-curve');
    expect(entry?.label).toBe('Memetics Curve (EVM)');
    expect(entry?.soon, 'a deployed launcher opens nothing by itself').toBe(true);
  });

  // Mainnet is deployed, so the outcome assertions pass for the old mainnet-only gate too; the
  // source check pins the input, the registry, which is the part that was wrong.
  it('marks /eth-curve on whether the curve launches ANYWHERE, not just on mainnet', () => {
    const chains = deployedCurveChains();
    const entry = ALL_NAV.find((n) => n.to === '/eth-curve');
    // Off on every rail (answer twenty-six): no LIVE pill until the curve's own switch opens it.
    expect(entry?.live, 'no LIVE pill while launching is off').toBe(false);
    expect(entry?.soon, 'a closed launcher reads as off').toBe(true);
    expect(chains.filter((c) => c.chainId !== 1).map((c) => c.chainId)).toContain(4663);
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'navConfig.ts'), 'utf8');
    expect(source.length, 'navConfig.ts could not be read').toBeGreaterThan(1000);
    const start = source.indexOf("to: '/eth-curve'");
    expect(start, 'the /eth-curve entry is not where this guard looks').toBeGreaterThan(-1);
    const entrySource = source.slice(start, source.indexOf('},', start));
    expect(entrySource, 'the mark must read the switch and the registry, not one chain').toContain('isCurveLaunchOpen()');
    expect(entrySource).not.toContain('CURVE_LAUNCHER_ADDRESS');
  });
});

// Swap opens the Solana swap (build 2, 2026-11-01: the island's traffic is Solana), except inside
// an EVM room, where it opens the EVM swap. Read at render: a door switches the skin in place, so
// a value taken at import keeps the previous room's swap. ChainSwitch keeps the other chain one
// click away.
describe('tradeRoute', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  const swapWord = () => BAR_NAV.find((w) => w.label === 'Swap')?.to;
  const swapSection = () => NAV_SECTIONS.find((s) => s.heading === 'Swap')!;

  it('opens the Solana swap with no room, and follows the skin with no module reload', () => {
    expect(tradeRoute(), 'a stranger with no room lands on the Solana swap').toBe('/solana');
    // Island answer twenty-seven: with no room the bar's Swap raises the Buy sheet over the home, on the bungalow row.
    expect(swapWord()).toBe('/?sheet=buy');
    expect(swapSection().primaryTo).toBe('/solana');

    window.localStorage.setItem('tegridy-bungalow', 'venue');
    expect(tradeRoute(), 'the venue sentinel is no room').toBe('/solana');
    expect(swapWord()).toBe('/?sheet=buy');

    window.localStorage.setItem('tegridy-bungalow', 'bayla');
    expect(tradeRoute(), 'a Solana room lands on the Solana swap').toBe('/solana');
    // Island answer twenty-five, build 3: in a room the sheet acts on, the bar's Swap raises its Buy sheet over the room.
    expect(swapWord()).toBe('/bayla?sheet=buy');

    window.localStorage.setItem('tegridy-bungalow', 'toweli');
    expect(tradeRoute(), 'the classic TOWELI room lands on the Ethereum swap').toBe('/swap');
    // Owner, 2026-11-11: a room on Ethereum opens the sheet too, on Ethereum, on its own coin.
    expect(swapWord()).toBe('/toweli?sheet=buy');
    expect(swapSection().primaryTo).toBe('/swap');

    window.localStorage.setItem('tegridy-bungalow', 'pepe');
    expect(tradeRoute(), "PEPE's room, on Ethereum").toBe('/swap');
    window.localStorage.setItem('tegridy-bungalow', 'drb');
    expect(tradeRoute(), "DRB's room, on Base").toBe('/swap');
  });

  // Island answer twenty-five, build 3: in a room the sheet acts on, Swap and Add raise its sheet over the room.
  it('in a room the sheet acts on, the bar’s Swap and Add open its Buy and Add sheets; anywhere else, their sections', () => {
    const addWord = () => BAR_NAV.find((w) => w.label === 'Add')?.to;
    for (const id of ['bayla', 'bobo', 'soy', 'brainlet', 'rizz']) {
      window.localStorage.setItem('tegridy-bungalow', id);
      expect(swapWord(), id).toBe(`/${id}?sheet=buy`);
      expect(addWord(), id).toBe(`/${id}?sheet=add`);
    }
    // Owner, 2026-11-11: not only Solana's rooms. A room on Ethereum or Base raises the sheet on its own network:
    // Swap where that network's swap lists its coin, Add where the venue's add / remove form runs there.
    // (Add used to send an Ethereum room to /pools, the Solana list.)
    window.localStorage.setItem('tegridy-bungalow', 'pepe');
    expect(swapWord()).toBe('/pepe?sheet=buy');
    expect(addWord()).toBe('/pepe?sheet=add');
    window.localStorage.setItem('tegridy-bungalow', 'drb');
    expect(addWord()).toBe('/drb?sheet=add');
    window.localStorage.clear();
    expect(swapWord()).toBe('/?sheet=buy');
    expect(addWord()).toBe('/pools');
  });

  // Island answer twenty-seven: the Buy sheet is no longer a room's alone. With no room the bar's
  // Swap raises it over the home, on the bungalow row with nothing lit; Add stays the pools list
  // (a pool is one coin), and Island stays the home.
  it('with no room, the bar’s Swap raises the Buy sheet over the home; Add and Island are as they were', () => {
    const word = (label: string) => BAR_NAV.find((w) => w.label === label)?.to;
    expect(word('Swap')).toBe('/?sheet=buy');
    expect(opensSheet(word('Swap')!), 'a press on it is the sheet’s, so its Back pops back').toBe(true);
    expect(readSheet('?sheet=buy'), 'no coin named: the row, nothing lit').toEqual({ kind: 'buy', coin: null, net: null, all: false, vwap: false });
    expect(word('Add')).toBe('/pools');
    expect(word('Island')).toBe('/');
  });

  it('lands on a tab the Swap section really has, in every room', () => {
    for (const id of [null, 'bayla', 'toweli', 'pepe', 'qr']) {
      window.localStorage.clear();
      if (id) window.localStorage.setItem('tegridy-bungalow', id);
      expect(swapSection().items.map((i) => i.to), String(id)).toContain(tradeRoute());
    }
  });

  it('opens the EVM swap with no room while the Solana swap is off, so the word never leaves its strip', async () => {
    vi.resetModules();
    vi.doMock('./solana', async (importOriginal) => ({
      ...(await importOriginal<typeof import('./solana')>()),
      isSolanaSwapLive: () => false,
    }));
    try {
      const off = await import('./navConfig');
      expect(off.SWAP_SECTION.items.map((i) => i.to)).not.toContain('/solana');
      expect(off.tradeRoute()).toBe('/swap');
    } finally {
      vi.doUnmock('./solana');
      vi.resetModules();
    }
  });
});

// Build 2 (2026-11-01): the Solana curve leads the Launch strip. The word opens the curve only
// while launching on Solana is on (curveWriteFlag.ts), else the launchpad: an off page is listed
// on no strip (law 23).
describe('the Launch word', () => {
  async function withCurve(on: boolean) {
    vi.resetModules();
    vi.doMock('./launcher/solana/curveWriteFlag', () => ({ isCurveWriteEnabled: () => on }));
    try {
      return await import('./navConfig');
    } finally {
      vi.doUnmock('./launcher/solana/curveWriteFlag');
      vi.resetModules();
    }
  }

  it('lists the Solana curve first, the launch door second', async () => {
    const nav = await withCurve(true);
    expect(nav.LAUNCH_SECTION.items.map((i) => i.to)).toEqual(['/curve-launch', '/launch', '/eth-curve', '/launch-simulator']);
    expect(nav.LAUNCH_SECTION.hub).toBe('/curve-launch');
  });

  it('opens the launch door even while launching on Solana is on (answer twenty-six)', async () => {
    const nav = await withCurve(true);
    expect(nav.BAR_NAV.find((w) => w.label === 'Launch')?.to).toBe('/launch');
    // The menu's Launch is a page under Island (owner, 2026-11-10).
    expect(nav.INDEX_GROUPS.find((g) => g.heading === 'Island')?.items.find((i) => i.label === 'Launch')?.to).toBe('/launch');
  });

  it('opens the launchpad while it is off, and is lit on both', async () => {
    const nav = await withCurve(false);
    const word = nav.BAR_NAV.find((w) => w.label === 'Launch')!;
    expect(nav.ALL_NAV.find((n) => n.to === '/curve-launch')?.soon, 'the precondition: the curve is off').toBe(true);
    expect(word.to).toBe('/launch');
    expect(nav.INDEX_GROUPS.find((g) => g.heading === 'Island')?.items.find((i) => i.label === 'Launch')?.to).toBe('/launch');
    for (const path of ['/curve-launch', '/launch']) expect(word.lit(path, ''), path).toBe(true);
  });
});

// Earn shows the bungalow selected (owner, 2026-10-15): the word opens the room's own pool,
// read at render as Swap's is. With no room, and for the venue sentinel, it opens the list.
describe('earnRoute', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  const earnWord = () => BAR_NAV.find((w) => w.label === 'Earn');

  it("opens the room's pool, and follows the skin with no module reload", () => {
    expect(earnRoute()).toBe('/earn');
    expect(earnWord()?.to).toBe('/earn');

    window.localStorage.setItem('tegridy-bungalow', 'bayla');
    expect(earnRoute(), "BAYLA's room opens BAYLA's pool, not every pool").toBe('/earn/bayla');
    expect(earnWord()?.to).toBe('/earn/bayla');

    window.localStorage.setItem('tegridy-bungalow', 'toweli');
    expect(earnWord()?.to, "TOWELI's room opens the classic farm").toBe('/earn/toweli');

    window.localStorage.setItem('tegridy-bungalow', 'venue');
    expect(earnWord()?.to, 'the venue sentinel is no room').toBe('/earn');
  });

  it('stays lit on the pool it opens', () => {
    window.localStorage.setItem('tegridy-bungalow', 'pepe');
    expect(earnWord()?.lit('/earn/pepe', '')).toBe(true);
  });
});

// Pools follows the room as Earn does (owner, 2026-10-17: "the wiring for the pages inside the
// bayla bungalow is off"): in a Solana room with a coin it opens the Add / Remove tab on that coin.
describe('poolsRoute', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("opens on the room's coin in a Solana room, and as for anyone elsewhere", () => {
    expect(poolsRoute()).toBe('/pools');
    expect(POOLS_SECTION.primaryTo).toBe('/pools');

    window.localStorage.setItem('tegridy-bungalow', 'bayla');
    const bayla = BUNGALOWS.find((b) => b.id === 'bayla')!;
    expect(poolsRoute(), "BAYLA's room opens on BAYLA").toBe(`/pools?mint=${bayla.address}`);
    expect(POOLS_SECTION.primaryTo).toBe(`/pools?mint=${bayla.address}`);

    window.localStorage.setItem('tegridy-bungalow', 'toweli');
    expect(poolsRoute(), 'an Ethereum room keeps the tab as it opens for anyone').toBe('/pools');
  });
});

// Island stays in the room (owner, 2026-10-17, of the word it replaced: "inside a room, Heat
// (top bar and phone bar) should open that room's own page, like /bayla, instead of leaving for
// the venue home").
describe('islandRoute', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  const islandWord = () => BAR_NAV.find((w) => w.label === 'Island')!;

  it("opens the room's own page inside a room, and the venue home elsewhere", () => {
    expect(islandRoute()).toBe('/');
    expect(islandWord().to).toBe('/');
    window.localStorage.setItem('tegridy-bungalow', 'venue');
    expect(islandWord().to, 'the venue sentinel is no room').toBe('/');
    window.localStorage.setItem('tegridy-bungalow', 'bayla');
    expect(islandWord().to, "BAYLA's room stays in BAYLA's room").toBe('/bayla');
    window.localStorage.setItem('tegridy-bungalow', 'toweli');
    expect(islandWord().to, "TOWELI's room stays in TOWELI's room").toBe('/toweli');
  });

  it("lights alone on the room's own page, another room's door, and the home with or without its hall", () => {
    window.localStorage.setItem('tegridy-bungalow', 'bayla');
    for (const [path, hash] of [['/bayla', ''], ['/pepe', ''], ['/', '#hall'], ['/', '']] as const) {
      expect(islandWord().lit(path, hash), `${path}${hash}`).toBe(true);
      expect(BAR_NAV.filter((w) => w.lit(path, hash)).length, `${path}${hash}`).toBe(1);
    }
    expect(litWord('/earn/bayla')?.label, "the room's pool is Earn's").toBe('Earn');
  });
});

// Owner, 2026-10-18: "put marketplace, nft finance, and other things here that dont have a
// direct access on the app ... until we can organize them better". One tap each from the menu.
// Owner, 2026-10-18: the shadowed features went in the side nav "until we can organize them
// better"; 2026-10-19: organised, under their sections' words, on the desktop as on a phone.
describe("the menu's index", () => {
  const pages = () => INDEX_PAGES.map((i) => i.to);
  const group = (heading: string) => INDEX_GROUPS.find((g) => g.heading === heading)!;

  // Owner, 2026-11-10: "we are just cleaning up the menu a bit". Launch and Check left as groups.
  it('runs Island, Swap, Pools, Earn, then the records', () => {
    expect(INDEX_GROUPS.map((g) => g.heading)).toEqual(['Island', 'Swap', 'Pools', 'Earn', 'Records']);
    for (const s of NAV_SECTIONS.filter((sec) => sec.heading !== 'Launch' && sec.heading !== 'Check')) {
      expect(group(s.heading).to, `${s.heading}'s word`).toBe(s.primaryTo ?? s.hub);
    }
    expect(group('Records').to).toBeUndefined();
    expect(group('Records').items).toEqual(DRAWER_LINKS);
  });

  it("carries every page that is on and not parked under its section's word, in tab order", () => {
    for (const s of NAV_SECTIONS.filter((sec) => sec.heading !== 'Launch' && sec.heading !== 'Check')) {
      const own = s.items.filter((i) => !i.soon && !i.unlisted && !MENU_PARKED.has(i.to)).map((i) => i.to);
      expect(group(s.heading).items.map((i) => i.to).filter((to) => own.includes(to)), s.heading).toEqual(own);
    }
  });

  // Owner, 2026-11-10: "hide all these except lore under island", and Launch under Island, "that
  // takes you to the launch page". Owner, 2026-11-12: the marketplace, back in the menu.
  // Owner, 2026-11-19: the city in the menu under Island too. Dashboard joins them once a
  // wallet connects (NavDrawer.tsx).
  it('lists only City, Lore, Launch and Marketplace under Island', () => {
    expect(group('Island').items.map((i) => [i.to, indexName(group('Island'), i)])).toEqual([
      ['/city', 'City'],
      ['/lore', 'Lore'],
      ['/launch', 'Launch'],
      ['/nakamigos', 'Marketplace'],
    ]);
  });

  it('lists Staking, NFT Loans and Rewards under Earn, never Yield Routing, Copy Trading or Checkout', () => {
    const earnPages = group('Earn').items.map((i) => i.to);
    for (const p of ['/yield', '/copy-trading', '/checkout']) expect(earnPages, p).not.toContain(p);
    expect(earnPages[0]).toBe('/earn');
  });

  // Owner, 2026-11-11, of the strip then named Lock: "remove yield copy trading and checkout". Each stays in
  // the section, so Earn lights on its page and its own tab shows there (RouteTabs.tsx), and routed.
  it("takes Yield Routing, Copy Trading and Checkout off Earn's strip, still Earn's and still routed", () => {
    const routed = new Set(ROUTES.map((r) => r.path));
    // Owner, 2026-12-09: the reward funds join the strip ("Yes, list it").
    expect(EARN_SECTION.items.filter((i) => !i.unlisted).map((i) => i.to)).toEqual(['/earn', '/nft-finance', '/rewards']);
    for (const p of ['/yield', '/copy-trading', '/checkout']) {
      expect(EARN_SECTION.items.find((i) => i.to === p)?.unlisted, p).toBe(true);
      expect(litWord(p)?.label, p).toBe('Earn');
      expect(routed, `${p} is off the strip but no route draws it`).toContain(p);
    }
    expect(ALL_NAV.filter((n) => n.unlisted).map((n) => n.to), 'only Earn has unlisted tabs').toEqual(['/yield', '/copy-trading', '/checkout']);
  });

  it("lists the reward funds on Earn's strip and in the menu, lit as Earn on their own page", () => {
    const routed = new Set(ROUTES.map((r) => r.path));
    const rewards = EARN_SECTION.items.find((i) => i.to === '/rewards');
    expect(rewards?.unlisted).toBeUndefined();
    expect(rewards?.soon).toBeUndefined();
    expect(rewards?.tabLabel).toBe('Rewards');
    expect(INDEX_PAGES.map((i) => i.to)).toContain('/rewards');
    expect(litWord('/rewards')?.label).toBe('Earn');
    expect(routed).toContain('/rewards');
  });

  it('keeps every parked page routed, so it still opens by its address', () => {
    const routed = new Set(ROUTES.map((r) => r.path));
    for (const p of MENU_PARKED) {
      expect(routed, `${p} is parked but no route draws it`).toContain(p);
      expect(pages(), `${p} is parked`).not.toContain(p);
    }
  });

  it("names a page by its tab label under the word, unless that only repeats the word", () => {
    const swap = group('Swap');
    expect(indexName(swap, swap.items.find((i) => i.to === '/swap')!)).toBe('Ethereum');
    const earnGroup = group('Earn');
    expect(indexName(earnGroup, earnGroup.items.find((i) => i.to === '/earn')!)).toBe('Staking');
    expect(indexName(earnGroup, earnGroup.items.find((i) => i.to === '/nft-finance')!)).toBe('NFT Loans');
  });

  it('lands the Pools word on /pools, the Add / Remove page', () => {
    expect(group('Pools').to).toBe('/pools');
  });

  // Owner, 2026-11-11: "under pools remove zap", and one Add / Remove, "what the venue amm tab is
  // calling", with no Venue AMM row. The Ethereum form and Zap keep their EVM strip tabs.
  it('lists Add / Remove (the /pools page) and Range under Pools, never Zap or the Ethereum form', () => {
    const pools = group('Pools');
    expect(pools.items.map((i) => [i.to, indexName(pools, i)])).toEqual([
      ['/pools', 'Add / Remove'],
      ...(rangePoolsVisible() ? [['/range-pools', 'Range']] : []),
      ['/hyperevm-pools', 'HyperEVM'],
    ]);
  });

  it('gives every group a picture of its own in the menu', () => {
    const arts = INDEX_GROUPS.filter((g) => g.heading !== 'Records').map((g) => g.art);
    expect(new Set(arts).size, 'two groups share a picture').toBe(arts.length);
    expect(arts, "0 is the menu's own picture, and the records'").not.toContain(0);
  });

  it('opens a routed page with every entry, each once', () => {
    const routed = new Set(ROUTES.map((r) => r.path));
    for (const to of pages()) expect(routed, `${to} is listed but no route draws it`).toContain(to);
    expect(new Set(pages()).size, 'a page is listed twice').toBe(pages().length);
  });

  it('lists no page that is off today', () => {
    const off = ALL_NAV.filter((n) => n.soon).map((n) => n.to);
    for (const to of pages()) expect(off, `${to} is off, and its own strip hides it`).not.toContain(to);
  });

  // Every page that can be off today is parked or unlisted, so the guard above cannot fail on its
  // own: the filter itself drops an off page, an unlisted one and a parked one, and keeps the rest.
  it('drops a page the moment it is off, as its strip does, and every unlisted and parked page', () => {
    const on = { to: '/lore', label: 'Lore' };
    const off = { to: '/zap', label: 'Zap', soon: true };
    const unlisted = { to: '/zap', label: 'Zap', unlisted: true };
    expect(menuItems([on, off, unlisted, { to: '/gallery', label: 'Gallery' }])).toEqual([on]);
  });
});
