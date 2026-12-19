// @vitest-environment node
// Every address the reward funds use, pinned three ways: derived from its seeds, matched to
// its row in scripts/addresses.json, and (for the staking pools) to the site's own list.
import { readFileSync } from 'node:fs';
import { PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { BAYLA_MINT, LADDER_MAINNET_PROGRAM, ROOM_LADDER_POOLS, VENUE_LADDER_POOLS } from '../bungalows';
import {
  ATA_PROGRAM,
  BAYLA_REWARD_VAULT,
  CP_SWAP_PROGRAM,
  DEFAULT_LADDER_POOL,
  FUNDS,
  JITO_DISTRIBUTOR,
  LADDER_POOLS,
  LADDER_PROGRAM,
  RANGE_PROGRAM,
  SQUADS_PROGRAM,
  TEAM_MULTISIG,
  TOKEN_2022_PROGRAM,
  TREASURY_BAYLA_ACCOUNT,
  TREASURY_VAULT,
} from './constants.js';

const registry = JSON.parse(readFileSync(new URL('../../../scripts/addresses.json', import.meta.url), 'utf-8')) as { solana: { id: string; address: string }[] };
const row = (id: string) => registry.solana.find((e) => e.id === id)?.address;
const vault = (index: number) =>
  PublicKey.findProgramAddressSync([Buffer.from('multisig'), new PublicKey(TEAM_MULTISIG).toBuffer(), Buffer.from('vault'), Buffer.from([index])], new PublicKey(SQUADS_PROGRAM))[0].toBase58();

describe('the reward funds\' addresses', () => {
  it('each fund is the team multisig\'s vault at its own index', () => {
    expect(TREASURY_VAULT).toBe(vault(0));
    expect(FUNDS.stakers.vaultIndex).toBe(1);
    expect(FUNDS.stakers.address).toBe(vault(1));
    expect(FUNDS.lps.vaultIndex).toBe(2);
    expect(FUNDS.lps.address).toBe(vault(2));
  });

  it('match their registry rows', () => {
    expect(row('squads-multisig')).toBe(TEAM_MULTISIG);
    expect(row('squads-vault')).toBe(TREASURY_VAULT);
    expect(row('squads-vault-stakers-fund')).toBe(FUNDS.stakers.address);
    expect(row('squads-vault-lps-fund')).toBe(FUNDS.lps.address);
    expect(row('squads-vault-bayla-ata')).toBe(TREASURY_BAYLA_ACCOUNT);
    expect(row('jito-merkle-distributor-program')).toBe(JITO_DISTRIBUTOR);
    expect(row('bayla-ladder-program')).toBe(LADDER_PROGRAM);
    expect(row('bayla-ladder-reward-vault')).toBe(BAYLA_REWARD_VAULT);
    expect(row('cp-swap-program-restart')).toBe(CP_SWAP_PROGRAM);
    expect(row('range-clmm-program')).toBe(RANGE_PROGRAM);
    expect(row('bayla-ladder-pool')).toBe(DEFAULT_LADDER_POOL);
  });

  it('the treasury\'s BAYLA account is its own associated account under Token-2022', () => {
    const ata = PublicKey.findProgramAddressSync(
      [new PublicKey(TREASURY_VAULT).toBuffer(), new PublicKey(TOKEN_2022_PROGRAM).toBuffer(), new PublicKey(BAYLA_MINT).toBuffer()],
      new PublicKey(ATA_PROGRAM),
    )[0];
    expect(ata.toBase58()).toBe(TREASURY_BAYLA_ACCOUNT);
  });

  it('the staking pools are the site\'s own: BAYLA\'s, the four rooms\', then Call to Arms\' two', () => {
    expect(LADDER_PROGRAM).toBe(LADDER_MAINNET_PROGRAM);
    const [bayla, ...rest] = LADDER_POOLS;
    const rooms = rest.slice(0, 4);
    expect(bayla.mint).toBe(BAYLA_MINT);
    expect(bayla.pool).toBe(DEFAULT_LADDER_POOL);
    expect(Object.fromEntries(rooms.map((l) => [l.symbol.toLowerCase(), l.pool]))).toEqual(ROOM_LADDER_POOLS);
    for (const l of rooms) expect(row(`ladder-pool-${l.symbol.toLowerCase()}`)).toBe(l.pool);
    const venue = rest.slice(4);
    expect(venue.map((l) => l.symbol)).toEqual(['btrumpet', 'BIG BRAIN']);
    expect(venue.map((l) => l.pool)).toEqual([VENUE_LADDER_POOLS['call-to-arms'], VENUE_LADDER_POOLS['big-brain']]);
    for (const [l, id] of [[venue[0]!, 'btrumpet'], [venue[1]!, 'bigbrain']] as const) expect(row(`ladder-pool-${id}`)).toBe(l.pool);
  });

  it('every pool is the program\'s own pool for its coin, and its coin\'s accounts are that pool\'s and the treasury\'s', () => {
    const program = new PublicKey(LADDER_PROGRAM);
    const pda = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, program)[0].toBase58();
    for (const l of LADDER_POOLS) {
      expect(pda([Buffer.from('pool'), new PublicKey(l.mint).toBuffer(), Buffer.from([0])])).toBe(l.pool);
      expect(pda([Buffer.from('rvault'), new PublicKey(l.pool).toBuffer()])).toBe(l.notify.rewardVault);
      // The treasury's associated account under the coin's own token program.
      const ata = PublicKey.findProgramAddressSync(
        [new PublicKey(TREASURY_VAULT).toBuffer(), new PublicKey(l.tokenProgram).toBuffer(), new PublicKey(l.mint).toBuffer()],
        new PublicKey(ATA_PROGRAM),
      )[0];
      expect(ata.toBase58()).toBe(l.notify.treasuryAccount);
    }
  });
});
