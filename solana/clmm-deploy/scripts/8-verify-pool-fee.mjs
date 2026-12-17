#!/usr/bin/env node
// CHECK THE POOL FEE CHANGE, after the vault proposal executed. READ-ONLY.
// Every fee setting this folder pins is read: each one the proposal changes must charge the new
// fee with every other field as before, and each one it does not change must read as pinned.
//
//   node 8-verify-pool-fee.mjs [--rpc <url>]
import { CFG, args, connect, cluster, rpcFor, read, Report, main, web3 } from './lib/pack.mjs';
import { makeCore } from './lib/tiers.mjs';
import { changeStates, settingName } from './lib/tierFee.mjs';

await main(async () => {
  const a = args();
  a.known(['--rpc']);
  if (!CFG.changes) throw new Error('this folder sets no pool fee: it is not a pool-fee folder');
  const conn = connect(rpcFor(a));
  const c = await cluster(conn, ['mainnet', 'local']);
  const R = new Report(`CHECK THE POOL FEE CHANGE, on ${c.words}\nRead-only: nothing is sent.\n`);
  const core = makeCore({ web3, cfg: CFG });
  const pct = (r) => `${r / 10000}%`;
  const split = (w, fee) => `LPs ${pct((fee * (1e6 - w.protocolFeeRate - w.fundFeeRate)) / 1e6)}, the vault ${pct((fee * w.protocolFeeRate) / 1e6)}, the Workshop ${pct((fee * w.fundFeeRate) / 1e6)} of each swap`;
  const s = {
    tiers: await read('the range fee tiers', () => core.tiers(conn)),
    poolTiers: await read('the standard-pool fee settings', () => core.poolTiers(conn)),
  };
  for (const x of changeStates(CFG, s)) {
    const w = x.t?.want;
    const at = `${settingName(x.c)} (${core.settingOf(x.c).toBase58()})`;
    if (x.state === 'after') R.pass(`${at}: ${pct(x.c.to)} of each swap (${split(w, x.c.to)}); every other field as before, the vault and the Workshop its owners`);
    else if (x.state === 'before') R.refuse(`${at} still charges ${pct(x.c.from)}: the vault proposal has not executed`);
    else R.refuse(`${at} reads ${x.state === 'absent' ? 'as not existing' : `OTHER values: ${JSON.stringify(x.t?.got)}`}. Stop and ask`);
  }
  const changed = (program, index) => CFG.changes.some((x) => x.program === program && x.index === index);
  for (const [list, program] of [[s.tiers, 'range'], [s.poolTiers, 'pool']]) {
    for (const t of list) {
      if (changed(program, t.want.index)) continue;
      const at = `${settingName({ program, index: t.want.index })}`;
      R.check(t.state === 'exact', `${at}: ${pct(t.want.tradeFeeRate)} of each swap, unchanged`, `${at} is not as pinned: ${JSON.stringify(t.got ?? t.state)}. Stop and ask`);
    }
  }
  const to = [...new Set(CFG.changes.map((x) => pct(x.to)))].join(', ');
  return R.end(`every pool fee setting this proposal changes charges ${to} now, with the same split and owners, and every other setting is unchanged.`, 'Do what the REFUSED line says.');
});
