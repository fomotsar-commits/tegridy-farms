// @vitest-environment node
// (PDA derivation needs the Node realm; see program.test.ts.)
//
// The island, answer forty §6 B: the add form's wait is depth, not weight. The venue read
// asked the program, then its ProgramData, then the fee tier, one after another; all three
// addresses follow from the program id, so they are asked in one round now. Every check the
// read makes is the same, and the stub's own pointer still decides which ProgramData counts.
import { describe, it, expect } from 'vitest';
import { PublicKey } from '@solana/web3.js';
import { browserCurveRpc } from '../../launcher/solana/curve/rpc';
import { BPF_LOADER_UPGRADEABLE_ID, readDeployment, type AccountSnapshot, type CurveRpc } from '../../launcher/solana/curve/read';
import { readVenue } from './read';
import { RECORDING, recordedRpc, recordedTier } from './mainnetVenueReplay.fixture';

const PROGRAM = new PublicKey(RECORDING.program);

/** Every account read is held until `release()`: what was asked before any answer is one round. */
function heldRpc(base: CurveRpc) {
  const asked: string[] = [];
  let waiting: (() => void)[] = [];
  const hold = <T>(address: PublicKey, read: () => Promise<T>) => {
    asked.push(address.toBase58());
    return new Promise<T>((resolve, reject) => waiting.push(() => void read().then(resolve, reject)));
  };
  const rpc: CurveRpc = {
    ...base,
    getAccountInfo: (a) => hold(a, () => base.getAccountInfo(a)),
    ...(base.getAccountMeta ? { getAccountMeta: (a: PublicKey) => hold(a, () => base.getAccountMeta!(a)) } : {}),
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  /** Answers everything asked so far; returns how many reads that was. */
  const release = async () => {
    await settle();
    const now = waiting;
    waiting = [];
    now.forEach((go) => go());
    await settle();
    return now.length;
  };
  return { rpc, asked, release, settle };
}

describe('the venue read, in one round (answer forty §6 B)', () => {
  it('asks the program, its ProgramData and the fee tier together, and reads the venue live as before', async () => {
    const h = heldRpc(browserCurveRpc(recordedRpc()));
    const read = readVenue(h.rpc, PROGRAM, 0);
    await h.settle();
    expect(new Set(h.asked)).toEqual(new Set([RECORDING.program, RECORDING.programData, RECORDING.tier0]));
    let rounds = 0;
    while ((await h.release()) > 0) rounds++;
    expect(rounds).toBe(1);
    const v = await read;
    expect(v.kind).toBe('live');
    if (v.kind === 'live') expect(v.config).toEqual(recordedTier(0));
  });

  it('a program that is not deployed is said at once: the fee tier’s read is not waited for', async () => {
    const rpc: CurveRpc = {
      async getAccountInfo(a: PublicKey) {
        return a.toBase58() === RECORDING.tier0 ? new Promise<never>(() => undefined) : null;
      },
      async getMinimumBalanceForRentExemption() {
        return 0;
      },
    };
    const v = await Promise.race([readVenue(rpc, PROGRAM, 0), new Promise((r) => setTimeout(() => r('still waiting on the tier'), 200))]);
    expect(v).toEqual({ kind: 'program', deployment: { kind: 'not-deployed' } });
  });

  // The train's second review (#1422): a tier missing when asked alongside may predate its own create_amm_config.
  it('a fee tier missing when asked alongside is asked again after the deployment: one made between the reads is read live', async () => {
    const base = browserCurveRpc(recordedRpc());
    const asks: Record<string, number> = {};
    const rpc: CurveRpc = {
      ...base,
      async getAccountInfo(a: PublicKey) {
        const k = a.toBase58();
        asks[k] = (asks[k] ?? 0) + 1;
        if ((k === RECORDING.tier0 || k === RECORDING.tier1) && asks[k] === 1) return null;
        return base.getAccountInfo(a);
      },
    };
    const v = await readVenue(rpc, PROGRAM, 0, { publicTier: true });
    expect(v.kind).toBe('live');
    if (v.kind === 'live') {
      expect(v.config).toEqual(recordedTier(0));
      expect(v.publicTier).toEqual({ kind: 'ok', config: recordedTier(1) });
    }
    expect([asks[RECORDING.tier0], asks[RECORDING.tier1]]).toEqual([2, 2]);
  });

  it('a fee tier missing after the deployment too is said as no tier, as before', async () => {
    const base = browserCurveRpc(recordedRpc());
    const rpc: CurveRpc = {
      ...base,
      async getAccountInfo(a: PublicKey) {
        return a.toBase58() === RECORDING.tier0 ? null : base.getAccountInfo(a);
      },
    };
    expect(await readVenue(rpc, PROGRAM, 0)).toEqual({ kind: 'no-config', programId: PROGRAM.toBase58() });
  });

  it('with the public tier: still one round, four accounts', async () => {
    const h = heldRpc(browserCurveRpc(recordedRpc()));
    const read = readVenue(h.rpc, PROGRAM, 0, { publicTier: true });
    await h.settle();
    expect(new Set(h.asked)).toEqual(new Set([RECORDING.program, RECORDING.programData, RECORDING.tier0, RECORDING.tier1]));
    let rounds = 0;
    while ((await h.release()) > 0) rounds++;
    expect(rounds).toBe(1);
    const v = await read;
    expect(v.kind === 'live' && v.publicTier).toEqual({ kind: 'ok', config: recordedTier(1) });
  });
});

// The same answers as the read that follows the stub first, for every way a deployment can be wrong.
describe('readDeployment with its ProgramData asked alongside: every answer as before', () => {
  const PROGRAM_DATA = PublicKey.findProgramAddressSync([PROGRAM.toBytes()], BPF_LOADER_UPGRADEABLE_ID)[0];
  const snap = (data: Uint8Array, lamports: number, executable = false, owner: PublicKey = BPF_LOADER_UPGRADEABLE_ID): AccountSnapshot => ({ data, lamports, owner, executable });
  const stub = (to: PublicKey, tag = 2) => {
    const b = new Uint8Array(36);
    new DataView(b.buffer).setUint32(0, tag, true);
    b.set(to.toBytes(), 4);
    return b;
  };
  const fake = (accounts: Record<string, AccountSnapshot | Error>) => {
    const reads: string[] = [];
    const rpc: CurveRpc & { reads: string[] } = {
      reads,
      async getAccountInfo(a: PublicKey) {
        reads.push(a.toBase58());
        const hit = accounts[a.toBase58()];
        if (hit instanceof Error) throw hit;
        return hit ?? null;
      },
      async getMinimumBalanceForRentExemption() {
        return 0;
      },
    };
    return rpc;
  };
  const elsewhere = new PublicKey('6TnZb1GTHhPAYsrbtwfELkqQrXyqCfv7V6s27RJKXHAF');
  const cases: [string, Record<string, AccountSnapshot | Error>][] = [
    ['deployed', { [PROGRAM.toBase58()]: snap(stub(PROGRAM_DATA), 1_141_440, true), [PROGRAM_DATA.toBase58()]: snap(new Uint8Array(0), 2_000_000_000) }],
    ['ProgramData gone: closed', { [PROGRAM.toBase58()]: snap(stub(PROGRAM_DATA), 1_141_440, true) }],
    ['ProgramData at zero lamports: closed', { [PROGRAM.toBase58()]: snap(stub(PROGRAM_DATA), 1_141_440, true), [PROGRAM_DATA.toBase58()]: snap(new Uint8Array(0), 0) }],
    ['ProgramData unreadable', { [PROGRAM.toBase58()]: snap(stub(PROGRAM_DATA), 1_141_440, true), [PROGRAM_DATA.toBase58()]: new Error('503 Service Unavailable') }],
    ['the stub points elsewhere: that account decides', { [PROGRAM.toBase58()]: snap(stub(elsewhere), 1_141_440, true), [PROGRAM_DATA.toBase58()]: snap(new Uint8Array(0), 2_000_000_000), [elsewhere.toBase58()]: snap(new Uint8Array(0), 0) }],
    ['a stub too short', { [PROGRAM.toBase58()]: snap(new Uint8Array(4), 1_141_440, true) }],
    ['a loader tag that is not Program', { [PROGRAM.toBase58()]: snap(stub(PROGRAM_DATA, 3), 1_141_440, true), [PROGRAM_DATA.toBase58()]: snap(new Uint8Array(0), 2_000_000_000) }],
    ['not a program', { [PROGRAM.toBase58()]: snap(new Uint8Array(36), 1_141_440, false, PROGRAM) }],
    ['another loader: deployed on its flag', { [PROGRAM.toBase58()]: snap(new Uint8Array(0), 1_141_440, true, new PublicKey('BPFLoader2111111111111111111111111111111111')) }],
    ['absent', {}],
    ['the program read fails', { [PROGRAM.toBase58()]: new Error('429 Too Many Requests') }],
  ];
  it.each(cases)('%s', async (_what, accounts) => {
    const before = await readDeployment(fake(accounts), PROGRAM);
    const alongside = await readDeployment(fake(accounts), PROGRAM, { programData: 'alongside' });
    expect(alongside).toEqual(before);
  });

  it('a ProgramData missing when asked alongside is asked again after the stub: a deploy between the two reads is not "closed"', async () => {
    // The ProgramData read lands before the deploy, the stub's after it.
    const deployed: Record<string, AccountSnapshot> = {
      [PROGRAM.toBase58()]: snap(stub(PROGRAM_DATA), 1_141_440, true),
      [PROGRAM_DATA.toBase58()]: snap(new Uint8Array(0), 2_000_000_000),
    };
    let programDataAsks = 0;
    const rpc: CurveRpc = {
      async getAccountInfo(a: PublicKey) {
        if (a.equals(PROGRAM_DATA) && programDataAsks++ === 0) return null;
        return deployed[a.toBase58()] ?? null;
      },
      async getMinimumBalanceForRentExemption() {
        return 0;
      },
    };
    expect(await readDeployment(rpc, PROGRAM, { programData: 'alongside' })).toEqual({ kind: 'deployed', executable: true });
    expect(programDataAsks).toBe(2);
  });

  it('a stub that points elsewhere is followed, never answered from the address it was expected at', async () => {
    const rpc = fake({ [PROGRAM.toBase58()]: snap(stub(elsewhere), 1_141_440, true), [PROGRAM_DATA.toBase58()]: snap(new Uint8Array(0), 2_000_000_000) });
    expect(await readDeployment(rpc, PROGRAM, { programData: 'alongside' })).toEqual({ kind: 'closed', programDataAddress: elsewhere.toBase58() });
    expect(rpc.reads).toContain(elsewhere.toBase58());
  });
});
