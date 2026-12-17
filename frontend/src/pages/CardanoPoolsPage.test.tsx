// The venue's own Cardano pools page, pressed through like a visitor would. As shipped (no
// deployment record) it says plainly that the pools are not open and builds nothing. With the
// batcher's test world deployed in its place, a deposit is reviewed, signed and sent, and the
// order it sends sits at OUR order script, never Minswap's; an order still open is cancelled
// from OUR order script's reference copy, never Minswap's. The press that opens the wallet is
// held: a tap signs nothing, and a hold signs once. The tank fills the boxes, and only them.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../contexts/ThemeContext';
import { holdPress, tapPress } from '../test/holdPress';
import { expectTold, figure } from '../test/tell';
import type { PrivateKey } from '@emurgo/cardano-serialization-lib-browser';
import type { Csl } from '../lib/cardano/csl';
import { composeAddress, hexToBytes, type ParsedAddress } from '../lib/cardano/address';
import { encodeDepositStep, encodeOrderDatum, MINSWAP_V2, orderAddressFor } from '../lib/cardano/minswapV2';
import { connectCardanoWallet, resetCardanoWalletForTests } from '../lib/cardano/walletStore';
import { HOLD_MS } from '../lib/hold';

const loads = vi.hoisted(() => ({ count: 0 }));
vi.mock('../lib/cardano/csl', async (orig) => {
  const real = await orig<typeof import('../lib/cardano/csl')>();
  const { readFileSync } = await import('node:fs');
  const { createRequire } = await import('node:module');
  const wasm = createRequire(import.meta.url).resolve('@emurgo/cardano-serialization-lib-browser/cardano_serialization_lib_bg.wasm');
  const g = globalThis as { __cardanoTestCsl?: ReturnType<typeof real.loadCslFromBytes> };
  return {
    ...real,
    loadCsl: () => {
      loads.count++;
      return (g.__cardanoTestCsl ??= real.loadCslFromBytes(readFileSync(wasm)));
    },
  };
});
// The deployment as shipped (null), or the batcher's test world in its place.
const deployment = vi.hoisted(() => ({ deployed: false, refused: false }));
vi.mock('../lib/cardano/ownPools/deployment', async (orig) => {
  const real = await orig<typeof import('../lib/cardano/ownPools/deployment')>();
  const { TEST_RECORD } = await import('../lib/cardano/ownPools/testWorld.fixture');
  const world = real.readOwnPoolsDeployment(TEST_RECORD);
  return {
    ...real,
    get OWN_POOLS() {
      if (deployment.refused) return real.readOwnPoolsDeployment({ ...TEST_RECORD, orderScriptHash: 'c3e28c36c3447315ba5a56f33da6a6ddc1770a876a8d9f0cb3a97c4c' });
      return deployment.deployed ? world : real.OWN_POOLS;
    },
  };
});
vi.mock('../lib/analytics', () => ({ trackPageView: vi.fn() }));
vi.mock('../components/ArtImg', () => ({ ArtImg: () => null }));
vi.mock('../lib/solana/lp/fieldStore', async (real) => ({ ...(await real<object>()), publishFieldPools: vi.fn() }));

import CardanoPoolsPage from './CardanoPoolsPage';
import { PLUTUS, TEST_RECORD, WORLD } from '../lib/cardano/ownPools/testWorld.fixture';
import { readOwnPoolsDeployment } from '../lib/cardano/ownPools/deployment';
import type { LpOrderNote } from '../lib/cardano/ownPools/lpWatch';
import { factoryDatumHex } from '../lib/cardano/ownPools/openPoolTx';
import { publishFieldPools } from '../lib/solana/lp/fieldStore';
import { testCsl } from '../lib/cardano/testkit.fixture';

const PARAMS = { txFeePerByte: 44, txFeeFixed: 155381, utxoCostPerByte: 4310, maxTxSize: 16384, maxValueSize: 5000, stakeAddressDeposit: 2000000, stakePoolDeposit: 500000000, minFeeRefScriptCostPerByte: 15 };
const TOK_INFO = [{ policy_id: WORLD.token.policyId, asset_name: WORLD.token.assetName, asset_name_ascii: 'TOK', fingerprint: 'asset1test', token_registry_metadata: { ticker: 'TOK', name: 'Test token', decimals: 6 }, cip68_metadata: null }];

let csl: Csl;
let key: PrivateKey;
let trader: ParsedAddress;
let submitted: string[] = [];
/** How many times the wallet was asked to sign, and whether it says no. */
let asked = 0;
let declines = false;
/** What the chain answers for our pool: the world's, or a variant a test swaps in. */
let poolAnswer: () => unknown[] = () => [poolRow()];
let assetAnswer: () => unknown = () => TOK_INFO;
/** Extra coins in the stand-in wallet (LP tokens). */
let extraUtxos: () => string[] = () => [];
/** What the chain answers for one UTxO (an order's status, or a cancel's fresh read). */
let utxoAnswer: () => unknown = () => [];
/** The venue's own list of its pools; undefined: the read fails. */
let factoryAnswer: () => unknown = () => undefined;

/** The world's pool row, its datum's total LP supply optionally replaced. */
function poolRow(totalLiquidity?: bigint) {
  const out = csl.TransactionOutput.from_hex(WORLD.pool.outputHex);
  const ma = out.amount().multiasset()!;
  const assets = [];
  for (let i = 0; i < ma.keys().len(); i++) {
    const p = ma.keys().get(i);
    const a = ma.get(p)!;
    for (let j = 0; j < a.keys().len(); j++) assets.push({ policy_id: p.to_hex(), asset_name: Buffer.from(a.keys().get(j).name()).toString('hex'), quantity: a.get(a.keys().get(j))!.to_str() });
  }
  let datum = WORLD.pool.datumHex;
  if (totalLiquidity !== undefined) {
    const c = csl.PlutusData.from_hex(datum).as_constr_plutus_data()!;
    const fields = csl.PlutusList.new();
    for (let i = 0; i < c.data().len(); i++) fields.add(i === 3 ? csl.PlutusData.new_integer(csl.BigInt.from_str(totalLiquidity.toString())) : c.data().get(i));
    datum = csl.PlutusData.new_constr_plutus_data(csl.ConstrPlutusData.new(c.alternative(), fields)).to_hex();
  }
  return { tx_hash: WORLD.pool.txHash, tx_index: 0, address: WORLD.pool.addressBech32, value: out.amount().coin().to_str(), asset_list: assets, inline_datum: { bytes: datum } };
}

function walletUtxoHex(i: number, lovelace: bigint, tok?: bigint): string {
  const input = csl.TransactionInput.new(csl.TransactionHash.from_hex(i.toString(16).padStart(64, 'b')), i);
  const value = csl.Value.new(csl.BigNum.from_str(lovelace.toString()));
  if (tok !== undefined) {
    const ma = csl.MultiAsset.new();
    ma.set_asset(csl.ScriptHash.from_hex(WORLD.token.policyId), csl.AssetName.new(hexToBytes(WORLD.token.assetName)), csl.BigNum.from_str(tok.toString()));
    value.set_multiasset(ma);
  }
  return csl.TransactionUnspentOutput.new(input, csl.TransactionOutput.new(csl.Address.from_bytes(hexToBytes(trader.hex)), value)).to_hex();
}

/** Another account, in another wallet. */
const another = () => composeAddress({ kind: 'key', hash: '11'.repeat(28) }, { kind: 'key', hash: '22'.repeat(28) });

function installWallet() {
  const api = {
    getNetworkId: async () => 1,
    getChangeAddress: async () => trader.hex,
    getUtxos: async () => [walletUtxoHex(1, 900_000_000n, 5_000_000_000n), walletUtxoHex(2, 40_000_000n), ...extraUtxos()],
    signTx: async (txHex: string) => {
      asked++;
      if (declines) throw { code: 2, info: 'user declined sign tx' };
      const tx = csl.FixedTransaction.from_hex(txHex);
      const ws = csl.TransactionWitnessSet.new();
      const keys = csl.Vkeywitnesses.new();
      keys.add(csl.make_vkey_witness(tx.transaction_hash(), key));
      ws.set_vkeys(keys);
      return ws.to_hex();
    },
    submitTx: async (txHex: string) => {
      submitted.push(txHex);
      return csl.FixedTransaction.from_hex(txHex).transaction_hash().to_hex();
    },
  };
  const wallet = (name: string, over = {}) => ({ name, enable: async () => ({ ...api, ...over }), isEnabled: async () => false });
  (window as unknown as { cardano: unknown }).cardano = { eternl: wallet('eternl'), lace: wallet('lace', { getChangeAddress: async () => another().hex }) };
}

function stubChain() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const u = new URL(url, 'https://site.test');
      const op = u.pathname.replace('/api/cardano/', '');
      const body =
        op === 'ownpool' ? poolAnswer()
        : op === 'ownfactory' ? factoryAnswer()
        : op === 'params' ? { ...PARAMS, costModels: { PlutusV2: PLUTUS.costModelV2 }, executionUnitPrices: { priceMemory: 0.0577, priceSteps: 7.21e-5 }, collateralPercentage: 150, maxCollateralInputs: 3 }
        : op === 'asset' ? assetAnswer()
        : op === 'tip' ? [{ abs_slot: 201256000, block_height: 14108900, block_time: 1792822300 }]
        : op === 'utxo' ? utxoAnswer()
        : op === 'txstatus' ? [{ tx_hash: u.searchParams.get('tx'), num_confirmations: null }]
        : undefined;
      if (body === undefined) return new Response('no', { status: 500 });
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
}

beforeAll(async () => {
  csl = await testCsl();
  key = csl.PrivateKey.generate_ed25519();
  trader = composeAddress({ kind: 'key', hash: key.to_public().hash().to_hex() }, { kind: 'key', hash: '73d3e74cbd4539a7ec925ef8ad057d945e3668021cf4f3e877d24d4d' });
});

beforeEach(() => {
  resetCardanoWalletForTests();
  submitted = [];
  asked = 0;
  declines = false;
  loads.count = 0;
  vi.mocked(publishFieldPools).mockClear();
  installWallet();
  stubChain();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as unknown as { cardano?: unknown }).cardano;
  localStorage.clear();
  deployment.deployed = false;
  deployment.refused = false;
  poolAnswer = () => [poolRow()];
  assetAnswer = () => TOK_INFO;
  extraUtxos = () => [];
  utxoAnswer = () => [];
  factoryAnswer = () => undefined;
});

const COIN_ID = WORLD.token.policyId + WORLD.token.assetName;
const task = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const box = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const typeIn = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const cta = () => screen.getByTestId('cardano-pools-cta') as HTMLButtonElement;
const factoryRows = () =>
  [['00', WORLD.lpName], [WORLD.lpName, `${'ff'.repeat(32)}00`]].map(([head, tail], i) => ({
    tx_hash: `f${i}`.repeat(32), tx_index: 0, address: composeAddress({ kind: 'script', hash: TEST_RECORD.factoryScriptHash }, null).bech32, value: '2000000',
    asset_list: [{ policy_id: WORLD.scripts.authen.hash, asset_name: '4d5346', quantity: '1' }], inline_datum: { bytes: factoryDatumHex(csl, head!, tail!) },
  }));
/** A coin of the wallet holding 1,000,000,000 of the pool's LP tokens. */
const lpCoin = () => {
  const input = csl.TransactionInput.new(csl.TransactionHash.from_hex('c'.repeat(64)), 3);
  const value = csl.Value.new(csl.BigNum.from_str('2000000'));
  const ma = csl.MultiAsset.new();
  ma.set_asset(csl.ScriptHash.from_hex(WORLD.scripts.authen.hash), csl.AssetName.new(hexToBytes(WORLD.lpName)), csl.BigNum.from_str('1000000000'));
  value.set_multiasset(ma);
  return csl.TransactionUnspentOutput.new(input, csl.TransactionOutput.new(csl.Address.from_bytes(hexToBytes(trader.hex)), value)).to_hex();
};

/** Through the form's one last button, as a visitor does. */
async function connect() {
  await waitFor(() => expect(cta()).toHaveTextContent('Connect a Cardano wallet'));
  fireEvent.click(cta());
  fireEvent.click(await screen.findByRole('button', { name: /Eternl/ }));
  await screen.findByTitle(trader.bech32);
}
/** The coin's id typed, and the pool behind it read. */
async function pickCoin() {
  typeIn('The coin paired with ADA', COIN_ID);
  await within(await screen.findByTestId('cardano-pools-coin')).findByText('TOK');
  await waitFor(() => expect(cta()).not.toHaveTextContent('Reading the pool…'), { timeout: 4000 });
}
const firstOutput = (hex: string) => csl.TransactionBody.from_bytes(csl.FixedTransaction.from_hex(hex).raw_body()).outputs().get(0);

function renderPage() {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/cardano-pools']}>
        <CardanoPoolsPage />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

describe('CardanoPoolsPage, as shipped (no deployment)', () => {
  it('says plainly the pools are not open, and every action button says so', async () => {
    renderPage();
    expectTold(screen.getByTestId('cardano-pools-not-open'), 'Not open yet: nothing here can be signed', /not on chain yet/);
    expectTold(screen.getByTestId('lp-positions'), 'None yet: the pools are not open', /No one can hold a venue Cardano pool token/);
    expect(screen.getByTestId('lp-all-pools-none')).toHaveTextContent('None yet: the pools are not open.');
    for (const name of ['Open a pool', 'Add liquidity', 'Remove liquidity']) {
      task(name);
      expect(cta()).toHaveTextContent('Pools are not open yet');
      expect(cta()).toBeDisabled();
    }
  });

  it('shows how money moves: what LPs keep, what the venue takes and its basis, and the opening fee', () => {
    renderPage();
    expect(screen.getByTestId('lp-earn-line')).toHaveTextContent('You earn about 0.26% of each trade. Venue: about 0.04%.');
    for (const name of ['Open a pool', 'Add liquidity', 'Remove liquidity']) {
      task(name);
      const money = screen.getByTestId('cardano-pools-money');
      expect(figure(money, 'You earn')).toBe('about 0.26% of each trade');
      expect(figure(money, 'Venue earns')).toBe('about 0.04% of each trade');
      expect(figure(money, 'Opening a pool')).toBe('73 ADA once, to the venue');
      expect(money).toHaveTextContent(/1,333 of each 10,000 of the 0\.3% fee/);
      expect(money).toHaveTextContent(/Paid to the venue’s treasury/);
    }
  });

  it('never loads the Cardano library or reads a pool before the pools exist', async () => {
    renderPage();
    typeIn('The coin paired with ADA', COIN_ID);
    await screen.findByText('TOK');
    typeIn('ADA to add', '10');
    await new Promise((r) => setTimeout(r, 400));
    expect(loads.count).toBe(0);
    const ops = (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map(([u]) => new URL(u, 'https://site.test').pathname);
    expect(ops.some((p) => p.includes('ownpool') || p.includes('ownfactory') || p.endsWith('/pool'))).toBe(false);
  });

  it('is on the sheet every network’s pools are on, with one heading, and says who runs the pools before any press', () => {
    const { container } = renderPage();
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Liquidity pools.']);
    expect(container.querySelector('.dwg-sheet')).toHaveAttribute('data-chain', 'cardano');
    const who = screen.getByText('Who runs them: two signatures and a 48-hour wait');
    expect(who).toBeVisible();
    expect(who.closest('details')).not.toHaveAttribute('open');
    expect(who.closest('details')).toHaveTextContent(/audited contracts under the venue’s keys, with a 48-hour wait and two signatures for any change to who runs them/);
  });
});

describe('CardanoPoolsPage, with the test world deployed', () => {
  it('names the coin by ticker and whole id, quotes from our pool, and sends the deposit to OUR order script', async () => {
    deployment.deployed = true;
    renderPage();
    await connect();
    await pickCoin();
    expect(screen.getByTestId('cardano-pools-coin').textContent).toContain(WORLD.token.policyId);
    typeIn('ADA to add', '10');
    expect(box('TOK to add').value).toBe('500');
    const quote = await screen.findByTestId('cardano-pools-quote', {}, { timeout: 4000 });
    expect(quote).toHaveTextContent(/You get about.*LP tokens/);
    expectTold(quote, 'Below that minimum, your coins come back', /at the pool’s own price/);
    expect(cta()).toHaveTextContent('Review deposit');
    fireEvent.click(cta());
    const review = await screen.findByTestId('cardano-pools-review', {}, { timeout: 8000 });
    expect(review.textContent).toContain(`TOK: ${WORLD.token.policyId}.${WORLD.token.assetName}`);
    expect(review).toHaveTextContent('You put in10 ADA and 500 TOK');
    expectTold(review, 'Checked: nothing in it pays anyone else', new RegExp(`touches your stake.*${trader.bech32}`));
    const sign = within(review).getByTestId('cardano-pools-sign');
    await tapPress(sign);
    expect([asked, submitted.length]).toEqual([0, 0]);
    await holdPress(sign);
    await waitFor(() => expect(submitted.length).toBe(1), { timeout: 4000 });
    expect(asked).toBe(1);
    const order = firstOutput(submitted[0]!);
    const payment = Buffer.from(order.address().to_bytes()).toString('hex').slice(2, 58);
    expect(payment).toBe(WORLD.scripts.order.hash);
    expect(payment).not.toBe(MINSWAP_V2.orderScriptHash);
    // The 10 ADA typed, the 2 ADA batcher fee and the 2 ADA deposit, and the pair of the 10 ADA.
    expect(order.amount().coin().to_str()).toBe('14000000');
    expect(order.amount().multiasset()!.get_asset(csl.ScriptHash.from_hex(WORLD.token.policyId), csl.AssetName.new(hexToBytes(WORLD.token.assetName))).to_str()).toBe('500000000');
    await screen.findByTestId('cardano-pools-order');
    expect(screen.getByTestId('cardano-pools-done')).toHaveTextContent('Order sent.');
    fireEvent.click(screen.getByRole('button', { name: 'Add more' }));
    expect(box('ADA to add').value).toBe('');
  }, 30_000);

  it('a wallet that says no: nothing was sent, and the form is whole again', async () => {
    deployment.deployed = true;
    declines = true;
    renderPage();
    await connect();
    await pickCoin();
    typeIn('ADA to add', '10');
    fireEvent.click(await screen.findByRole('button', { name: 'Review deposit' }, { timeout: 4000 }));
    await holdPress(await screen.findByTestId('cardano-pools-sign', {}, { timeout: 8000 }));
    expect(await screen.findByTestId('cardano-pools-done')).toHaveTextContent('You declined in the wallet. Nothing was sent.');
    expect([asked, submitted.length]).toEqual([1, 0]);
    expect(cta()).toBeEnabled();
    expect(box('ADA to add').value).toBe('10');
  }, 30_000);
});

describe('the tank', () => {
  it('a pour fills both boxes with the pool’s own pair, and a full one with all of the coin that runs out first', async () => {
    deployment.deployed = true;
    renderPage();
    await connect();
    await pickCoin();
    // 940 ADA and 5,000 TOK held, at 50 TOK for 1 ADA: the TOK runs out first.
    await waitFor(() => expect(screen.getByText('You have 5,000')).toBeVisible());
    typeIn('ADA level', '50');
    expect([box('ADA to add').value, box('TOK to add').value]).toEqual(['50', '2500']);
    typeIn('ADA level', '100');
    expect([box('ADA to add').value, box('TOK to add').value]).toEqual(['100', '5000']);
    expect(screen.getByTestId('cardano-pools-quote')).toHaveTextContent('You put in100 ADA and 5,000 TOK');
    expect([asked, submitted.length]).toEqual([0, 0]);
  }, 30_000);

  it('typed on the coin’s side, the ADA follows, and Max leaves the ADA the order needs', async () => {
    deployment.deployed = true;
    renderPage();
    await connect();
    await pickCoin();
    typeIn('TOK to add', '500');
    expect(box('ADA to add').value).toBe('10');
    fireEvent.click(await screen.findByRole('button', { name: 'Max ADA' }));
    expect(box('ADA to add').value).toBe('933');
    expect(box('TOK to add')).toHaveAccessibleDescription(/More than this wallet holds/);
  }, 30_000);

  it('opening: each coin pours by itself, and the two say the first price and what opening costs', async () => {
    deployment.deployed = true;
    poolAnswer = () => [];
    renderPage();
    task('Open a pool');
    await connect();
    await pickCoin();
    await waitFor(() => expect(screen.getByText('You have 5,000')).toBeVisible());
    typeIn('ADA level', '100');
    // 940 ADA less the 73 ADA fee, the 4.5 ADA the pool keeps, up to 2 ADA of network fee and 10 ADA of room.
    expect([box('ADA to put in').value, box('TOK to put in').value]).toEqual(['850.5', '']);
    typeIn('TOK level', '100');
    expect([box('ADA to put in').value, box('TOK to put in').value]).toEqual(['850.5', '5000']);
    expect(screen.getByTestId('cardano-pools-price')).toHaveTextContent('1 TOK = 0.1701 ADA');
    expectTold(screen.getByTestId('cardano-pools-price'), 'No market price is read here: check yours', /the first trader takes the difference/);
    const quote = screen.getByTestId('cardano-pools-quote');
    expect(quote).toHaveTextContent('Opening fee, to the venue’s treasury73 ADA');
    expect(quote).toHaveTextContent('The pool keeps, for good4.5 ADA');
    expect(cta()).toHaveTextContent('Review pool opening');
  }, 30_000);

  it('with no wallet the tank still pours, and the one press is to connect', async () => {
    deployment.deployed = true;
    renderPage();
    typeIn('The coin paired with ADA', COIN_ID);
    await screen.findByText('TOK');
    await waitFor(() => expect(box('TOK to add')).toBeEnabled(), { timeout: 4000 });
    typeIn('ADA level', '100');
    expect([box('ADA to add').value, box('TOK to add').value]).toEqual(['100', '5000']);
    expect(cta()).toHaveTextContent('Connect a Cardano wallet');
    expect(screen.queryByText(/^You have/)).toBeNull();
  }, 30_000);

  it('adding says in view that money can be lost', () => {
    renderPage();
    expectTold(screen.getByRole('note'), 'If the price moves, you can end with less than holding both', /Impermanent loss is real/);
  });
});

describe('every pool', () => {
  it('lists the venue’s own pools with their coin’s whole id, hands them to the tank farm, and Add opens the form on one', async () => {
    deployment.deployed = true;
    factoryAnswer = factoryRows;
    const page = renderPage();
    const row = await screen.findByTestId('lp-all-pools-row', {}, { timeout: 8000 });
    expect(row).toHaveTextContent('ADA/TOK');
    expect(row).toHaveTextContent(`TOK: ${WORLD.token.policyId}.${WORLD.token.assetName}`);
    expect(row).toHaveTextContent('Holds 100,000 ADA and 5,000,000 TOK');
    expect(within(row).getByTestId('lp-pool-cut')).toHaveTextContent('0.3% fee, the venue keeps 13.33% of it');
    expect(publishFieldPools).toHaveBeenLastCalledWith([{ address: WORLD.lpName, tokenMint: WORLD.lpName, name: 'ADA/TOK', usd: null, stocked: true }]);
    task('Remove liquidity');
    fireEvent.click(within(row).getByRole('button', { name: 'Add to ADA/TOK' }));
    expect(screen.getByRole('button', { name: 'Add liquidity' })).toHaveAttribute('aria-pressed', 'true');
    expect(box('The coin paired with ADA').value).toBe(COIN_ID);
    page.unmount();
    expect(publishFieldPools).toHaveBeenLastCalledWith(null);
  }, 30_000);

  it('a list that was not read says so, never that there are none', async () => {
    deployment.deployed = true;
    renderPage();
    await waitFor(() => expectTold(screen.getByTestId('lp-all-pools'), 'Cardano pools not read', /does not mean there are none/));
    expect(screen.queryByTestId('lp-all-pools-none')).toBeNull();
  }, 30_000);
});

describe('CardanoPoolsPage, after review', () => {
  it('after the pool moved, reads it again: the new figures show, and the next press reviews', async () => {
    deployment.deployed = true;
    renderPage();
    await connect();
    await pickCoin();
    typeIn('ADA to add', '10');
    const before = (await screen.findByTestId('cardano-pools-quote', {}, { timeout: 4000 })).textContent ?? '';
    // The pool's LP supply halves before the press: the fresh quote mints half the minimum shown.
    poolAnswer = () => [poolRow(BigInt(WORLD.pool.totalLiquidity) / 2n)];
    fireEvent.click(await screen.findByRole('button', { name: 'Review deposit' }, { timeout: 4000 }));
    await screen.findByText(/The pool moved past the minimum you saw/, {}, { timeout: 8000 });
    await waitFor(() => expect(screen.getByTestId('cardano-pools-quote').textContent).not.toBe(before), { timeout: 4000 });
    fireEvent.click(await screen.findByRole('button', { name: 'Review deposit' }, { timeout: 4000 }));
    await screen.findByTestId('cardano-pools-review', {}, { timeout: 8000 });
  }, 30_000);

  it('a box changed under a review drops it: nothing built for another amount can be signed', async () => {
    deployment.deployed = true;
    renderPage();
    await connect();
    await pickCoin();
    typeIn('ADA to add', '10');
    fireEvent.click(await screen.findByRole('button', { name: 'Review deposit' }, { timeout: 4000 }));
    await screen.findByTestId('cardano-pools-sign', {}, { timeout: 8000 });
    typeIn('ADA to add', '11');
    expect(screen.queryByTestId('cardano-pools-sign')).toBeNull();
    expect(cta()).toHaveTextContent('Review deposit');
  }, 30_000);

  it('a wallet switched under a hold takes the press away: neither wallet is asked to sign', async () => {
    deployment.deployed = true;
    renderPage();
    await connect();
    await pickCoin();
    typeIn('ADA to add', '10');
    fireEvent.click(await screen.findByRole('button', { name: 'Review deposit' }, { timeout: 4000 }));
    const sign = await screen.findByTestId('cardano-pools-sign', {}, { timeout: 8000 });
    const finger = { button: 0, pointerId: 1, clientX: 300, clientY: 300 };
    act(() => void fireEvent.pointerDown(sign, finger));
    await act(() => connectCardanoWallet('lace'));
    expect(screen.getByTitle(another().bech32)).toBeVisible();
    await act(async () => void (await new Promise((r) => setTimeout(r, HOLD_MS + 60))));
    await act(async () => void fireEvent.pointerUp(sign, finger));
    expect([asked, submitted.length]).toEqual([0, 0]);
  }, 30_000);

  it('a position whose coin could not be read shows no coin amount in the wrong units', async () => {
    deployment.deployed = true;
    assetAnswer = () => {
      throw new Error('no');
    };
    extraUtxos = () => [lpCoin()];
    renderPage();
    await connect();
    const row = await screen.findByTestId('lp-position', {}, { timeout: 8000 });
    await waitFor(() => expect(figure(row, 'Coin now')).toBe('not read'), { timeout: 4000 });
    expect(row).toHaveTextContent(/The coin could not be read just now/);
    expect(figure(row, 'Fees earned')).toBe('not known on this browser');
    expect(row.textContent).not.toMatch(/\d units/);
    expect(row.textContent).toContain(WORLD.lpName);
  }, 30_000);

  it('Take out opens the form on that position; a part of it is reviewed, and a hold signs the one withdrawal', async () => {
    deployment.deployed = true;
    extraUtxos = () => [lpCoin()];
    renderPage();
    await connect();
    const row = await screen.findByTestId('lp-position', {}, { timeout: 8000 });
    await within(row).findByText('ADA/TOK');
    expect(figure(row, 'ADA now')).toMatch(/^4,472\./);
    fireEvent.click(within(row).getByRole('button', { name: 'Take out of ADA/TOK' }));
    expect(box('The coin paired with ADA').value).toBe(COIN_ID);
    const half = await screen.findByRole('button', { name: '50%' });
    await waitFor(() => expect(box('LP tokens to take out')).toBeEnabled());
    fireEvent.click(half);
    expect(box('LP tokens to take out').value).toBe('500000000');
    fireEvent.click(await screen.findByRole('button', { name: 'Review withdrawal' }, { timeout: 4000 }));
    const review = await screen.findByTestId('cardano-pools-review', {}, { timeout: 8000 });
    expect(review).toHaveTextContent('You take out500,000,000 LP tokens');
    const sign = within(review).getByTestId('cardano-pools-sign');
    await tapPress(sign);
    expect(asked).toBe(0);
    await holdPress(sign);
    await waitFor(() => expect(submitted.length).toBe(1), { timeout: 4000 });
    const order = firstOutput(submitted[0]!);
    expect(Buffer.from(order.address().to_bytes()).toString('hex').slice(2, 58)).toBe(WORLD.scripts.order.hash);
    expect(order.amount().multiasset()!.get_asset(csl.ScriptHash.from_hex(WORLD.scripts.authen.hash), csl.AssetName.new(hexToBytes(WORLD.lpName))).to_str()).toBe('500000000');
  }, 30_000);

  it('a refused deployment record is said as refused, with its reason, never as "not on chain yet"', () => {
    deployment.refused = true;
    renderPage();
    const banner = screen.getByTestId('cardano-pools-not-open');
    expectTold(banner, 'Not open yet: nothing here can be signed', /record was refused \(it names one of Minswap’s own scripts\)/);
    expect(banner).not.toHaveTextContent(/not on chain yet/);
  });
});

describe('CardanoPoolsPage, an add order of yours still open', () => {
  const ORDER_TX = 'd1'.repeat(32);
  const dep = () => {
    const r = readOwnPoolsDeployment(TEST_RECORD);
    if (r.kind !== 'deployed') throw new Error('test record refused');
    return r.pools;
  };
  const lp = () => ({ policyId: WORLD.scripts.authen.hash, assetName: WORLD.lpName });

  function note(over: Partial<LpOrderNote> = {}): LpOrderNote {
    return {
      kind: 'deposit',
      txHash: ORDER_TX,
      orderIndex: 0,
      traderHex: trader.hex,
      traderPaymentHash: trader.payment.hash,
      token: WORLD.token,
      lp: lp(),
      tokenLabel: { ticker: 'TOK', decimals: 6 },
      amountAda: '10000000',
      amountToken: '500000000',
      lpAmount: '2000000',
      ttlSlot: 201256900,
      submitted: true,
      placedAt: Date.now(),
      ...over,
    };
  }

  /** The order at OUR order script, unspent, as Koios answers utxo_info extended. */
  function openOrder() {
    const datum = encodeOrderDatum(csl, { trader, lp: lp(), step: encodeDepositStep(csl, 10_000_000n, 500_000_000n, 2_000_000n), maxBatcherFee: 2_000_000n });
    return [
      {
        tx_hash: ORDER_TX,
        tx_index: 0,
        address: orderAddressFor(trader, dep()).bech32,
        value: '14000000',
        asset_list: [{ policy_id: WORLD.token.policyId, asset_name: WORLD.token.assetName, quantity: '500000000' }],
        inline_datum: { bytes: datum },
        is_spent: false,
      },
    ];
  }

  it('offers Cancel order, says what comes back, and sends the owner’s cancel from OUR order script', async () => {
    deployment.deployed = true;
    utxoAnswer = openOrder;
    localStorage.setItem('tegridy.ownpools.orders.v1', JSON.stringify([note()]));
    renderPage();
    await connect();
    const row = await screen.findByTestId('cardano-pools-order');
    await within(row).findByText(/Order placed/, {}, { timeout: 4000 });
    expectTold(row, 'A cancel brings all of it back, less the network fee', /Your 10 ADA and 500 TOK, the batcher fee and the 2 ADA deposit all come back to your wallet, less the network fee/);
    fireEvent.click(await within(row).findByRole('button', { name: 'Cancel order' }, { timeout: 4000 }));
    const review = await screen.findByTestId('cardano-pools-cancel-review', {}, { timeout: 8000 });
    expect(review.textContent).toMatch(/You get back\s*13\.\d+ ADA and 500 TOK/);
    expect(review.textContent).toContain(`TOK: ${WORLD.token.policyId}.${WORLD.token.assetName}`);
    expect(review.textContent).toMatch(/Batcher feeNone/);
    expect(review.textContent).toContain(trader.bech32);
    const sign = within(review).getByTestId('cardano-pools-cancel-sign');
    await tapPress(sign);
    expect([asked, submitted.length]).toEqual([0, 0]);
    await holdPress(sign);
    await waitFor(() => expect(submitted.length).toBe(1), { timeout: 4000 });
    expect(asked).toBe(1);
    const tx = csl.FixedTransaction.from_hex(submitted[0]!);
    const body = csl.TransactionBody.from_bytes(tx.raw_body());
    expect(body.inputs().get(0).transaction_id().to_hex()).toBe(ORDER_TX);
    const ref = body.reference_inputs()!.get(0);
    expect(`${ref.transaction_id().to_hex()}#${ref.index()}`).toBe(TEST_RECORD.orderRef.ref);
    expect(ref.transaction_id().to_hex()).not.toBe('cf4ecddde0d81f9ce8fcc881a85eb1f8ccdaf6807f03fea4cd02da896a621776');
    expect(tx.witness_set().redeemers()!.get(0).data().to_hex()).toBe('d87a80');
    expect(Buffer.from(body.outputs().get(0).address().to_bytes()).toString('hex')).toBe(trader.hex);
    await within(row).findByText(/Cancel sent/, {}, { timeout: 4000 });
    expect(within(row).queryByRole('button', { name: 'Cancel order' })).toBeNull();
  }, 30_000);

  it('offers no cancel while a cancel sent from here may still land', async () => {
    deployment.deployed = true;
    utxoAnswer = openOrder;
    localStorage.setItem('tegridy.ownpools.orders.v1', JSON.stringify([note({ cancel: { txHash: 'c1'.repeat(32), sentAt: Date.now(), ttlSlot: 201256900 } })]));
    renderPage();
    await connect();
    const row = await screen.findByTestId('cardano-pools-order');
    await within(row).findByText(/Cancel sent/, {}, { timeout: 4000 });
    expect(within(row).queryByRole('button', { name: 'Cancel order' })).toBeNull();
  }, 30_000);

  it('offers no cancel on an order the chain has not shown, one already settled, or a pool opening', async () => {
    deployment.deployed = true;
    utxoAnswer = () => [];
    const filled = note({ txHash: 'd2'.repeat(32), settled: { kind: 'filled', fillTx: 'f9'.repeat(32), lp: '2236067', ada: '0', token: '0' } });
    const opening = note({ txHash: 'd3'.repeat(32), kind: 'open', totalLiquidity: '2236077' });
    localStorage.setItem('tegridy.ownpools.orders.v1', JSON.stringify([note(), filled, opening]));
    renderPage();
    await connect();
    await waitFor(() => expect(screen.getAllByTestId('cardano-pools-order').length).toBe(3));
    await screen.findByText(/Filled:/, {}, { timeout: 4000 });
    await screen.findAllByText(/Sent. The chain has not shown it yet/, {}, { timeout: 4000 });
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull();
  }, 30_000);
});
