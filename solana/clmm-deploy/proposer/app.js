// The fee-tier page, or in a fee-change folder (config.json's `change`) the page that sets one tier's
// fee, or in a pool-fee folder (config.json's `changes`) the page that sets the fee of fee settings
// on both pool programs. Bundled with rolldown by stage.mjs into app.bundle.js. Every action re-reads the chain and
// re-decides first, then asks the network to work the transaction out without sending it, and only
// then hands it to your wallet to sign.
import * as web3 from '@solana/web3.js';
import { Buffer } from 'buffer';
import { makeCore, decide } from '../scripts/lib/tiers.mjs';
import { decideFee, decidePoolFee, feeEffectProblem, settingName } from '../scripts/lib/tierFee.mjs';
import { land } from '../scripts/lib/land.mjs';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const log = (w) => { const li = document.createElement('li'); li.textContent = `${new Date().toISOString().slice(11, 19)}  ${w}`; $('log').prepend(li); };
const cfg = await (await fetch('/config.json')).json();
const FEE = cfg.change ?? null;
const POOLFEE = cfg.changes ?? null;
const conn = new web3.Connection(`${location.origin}/rpc`, { commitment: 'confirmed', disableRetryOnRateLimit: true });
// A second RPC: before a signature the page checks one against the other, and after it the page
// sends the signed transaction through both.
const check = new web3.Connection(`${location.origin}/rpc-check`, { commitment: 'confirmed', disableRetryOnRateLimit: true });
const core = makeCore({ web3, cfg });
const sha256hex = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
let member = null;
let busy = false;

// ---- one tab at a time ------------------------------------------------------------------------
const tabs = new BroadcastChannel(POOLFEE ? 'pools-fee-page' : FEE ? 'range-pools-tier-fee-page' : 'range-pools-fee-tier-page');
let otherTab = false;
tabs.onmessage = (e) => { if (e.data === 'is anyone here?') tabs.postMessage('here'); if (e.data === 'here') { otherTab = true; render(); } };
tabs.postMessage('is anyone here?');

// ---- the network, and what the proposal does ----------------------------------------------
const genesis = await conn.getGenesisHash();
const net = genesis === cfg.genesis.mainnet ? 'mainnet' : genesis === cfg.genesis.devnet ? 'devnet' : 'local';
$('net').textContent = net === 'mainnet' ? 'MAINNET: real money' : net === 'local' ? 'A LOCAL rehearsal chain' : 'DEVNET: this page does not run on devnet';
$('net').className = `net ${net}`;
const okNet = (cfg.kind === 'mainnet' && net === 'mainnet') || (cfg.kind === 'rehearsal' && net === 'local');
const pct = (r) => `${(r / 10000).toLocaleString('en-US', { maximumFractionDigits: 4 })}%`;
const split = (t, fee) => `<td>${pct((fee * (1e6 - t.protocolFeeRate - t.fundFeeRate)) / 1e6)}</td><td>${pct((fee * t.protocolFeeRate) / 1e6)}</td><td>${pct((fee * t.fundFeeRate) / 1e6)}</td>`;
if (POOLFEE) {
  const want = (c) => (c.program === 'pool' ? cfg.pool.tiers : cfg.tiers).find((x) => x.index === c.index);
  const to = [...new Set(POOLFEE.map((c) => pct(c.to)))].join(', ');
  const from = [...new Set(POOLFEE.map((c) => pct(c.from)))].join(', ');
  document.title = `Our pools: the swap fee to ${to}`;
  $('title').textContent = `Our pools on Solana: the swap fee, from ${from} to ${to}`;
  const row = (c) => `<tr><td>${esc(settingName(c))}</td><td>${pct(c.from)}</td><td>${pct(c.to)}</td>${split(want(c), c.to)}<td><code>${core.settingOf(c).toBase58()}</code></td></tr>`;
  $('what').innerHTML = `<h2>What this one proposal does, when it executes</h2>
<p>It sets the fee of each swap on the fee settings below from ${from} to ${to}, and changes nothing else about them: the split, the owners and every other field stay as they are. It applies to every pool on each setting, and to every position in them. The vault signs it; it costs the vault nothing. ${cfg.notice.waived ? `The owner waived the seven days' notice for this change on ${esc(String(cfg.notice.waived.at).slice(0, 10))} (&ldquo;${esc(cfg.notice.waived.words)}&rdquo;): it can execute 48 hours after the second approval.` : `It cannot execute before the notice's end: seven days after the notice line went public on mvp-launch, and not before ${esc(cfg.notice.notBefore)}.`}</p>
<table><tr><th>Fee setting</th><th>Now</th><th>After</th><th>LPs keep, after</th><th>Venue (vault), after</th><th>Island (Workshop), after</th><th>Account</th></tr>
${POOLFEE.map(row).join('\n')}</table>
<p>Range program <code>${esc(cfg.programId)}</code> · standard-pool program <code>${esc(cfg.pool.programId)}</code> · vault <code>${esc(cfg.addr.vault)}</code> · Workshop <code>${esc(cfg.addr.workshop)}</code></p>
<p>${cfg.notice.waived ? 'The notice as it went public on mvp-launch (its date no longer holds the execute)' : 'The notice, exactly as it must stand on mvp-launch'}: <q>${esc(cfg.notice.line)}</q></p>`;
} else if (FEE) {
  const t = cfg.tiers.find((x) => x.index === FEE.index);
  document.title = `Range pools: fee tier ${FEE.index} to ${pct(FEE.to)}`;
  $('title').textContent = `Range pools: fee tier ${FEE.index}, from ${pct(FEE.from)} to ${pct(FEE.to)}`;
  $('what').innerHTML = `<h2>What this one proposal does, when it executes</h2>
<p>It sets fee tier ${FEE.index}'s fee from ${pct(FEE.from)} to ${pct(FEE.to)} of each swap, and changes nothing else: its price steps (${t.tickSpacing}), its split and its owners stay as they are, and tier ${cfg.tiers.filter((x) => x.index !== FEE.index).map((x) => x.index).join(', ')} is not touched. The vault signs it; it costs the vault nothing. It applies to every pool on the tier, and to every position in them.</p>
<table><tr><th></th><th>Fee of each swap</th><th>Price steps</th><th>LPs keep</th><th>Venue (vault)</th><th>Island (Workshop)</th><th>Account</th></tr>
<tr><td>Now</td><td>${pct(FEE.from)}</td><td>${t.tickSpacing}</td>${split(t, FEE.from)}<td rowspan="2"><code>${core.ammConfig(FEE.index).toBase58()}</code></td></tr>
<tr><td>After</td><td>${pct(FEE.to)}</td><td>${t.tickSpacing}</td>${split(t, FEE.to)}</tr></table>
<p>Program <code>${esc(cfg.programId)}</code> · vault <code>${esc(cfg.addr.vault)}</code> · Workshop <code>${esc(cfg.addr.workshop)}</code></p>`;
} else $('what').innerHTML = `<h2>What this one proposal does, when it executes</h2>
<p>It makes the range program's two fee tiers, with the island split, and points each tier's fund share at the island's Workshop. The vault signs it; the vault pays ${cfg.tiers.length} x 0.0012 SOL of rent.</p>
<table><tr><th>Tier</th><th>Fee of each swap</th><th>Price steps</th><th>LPs keep</th><th>Venue (vault)</th><th>Island (Workshop)</th><th>Account</th></tr>
${cfg.tiers.map((t) => `<tr><td>${t.index}</td><td>${pct(t.tradeFeeRate)}</td><td>${t.tickSpacing}</td><td>${pct((t.tradeFeeRate * (1e6 - t.protocolFeeRate - t.fundFeeRate)) / 1e6)}</td><td>${pct((t.tradeFeeRate * t.protocolFeeRate) / 1e6)}</td><td>${pct((t.tradeFeeRate * t.fundFeeRate) / 1e6)}</td><td><code>${core.ammConfig(t.index).toBase58()}</code></td></tr>`).join('')}</table>
<p>Program <code>${esc(cfg.programId)}</code> · vault <code>${esc(cfg.addr.vault)}</code> · Workshop <code>${esc(cfg.addr.workshop)}</code></p>`;

// ---- the wallet ---------------------------------------------------------------------------------
const provider = () => window.phantom?.solana ?? window.solflare ?? window.backpack?.solana ?? window.solana ?? null;
$('connect').onclick = async () => {
  const p = provider();
  if (!p) return log('no Solana wallet found in this browser');
  try { const r = await p.connect(); member = (r?.publicKey ?? p.publicKey).toBase58(); log(`connected ${member}`); } catch (e) { log(`not connected: ${e.message}`); }
  await refresh();
};
$('disconnect').onclick = async () => { try { await provider()?.disconnect(); } catch { /* the wallet decides */ } member = null; log('disconnected'); await refresh(); };

// ---- reading, deciding, showing --------------------------------------------------------------
let last = null;
async function notice() { try { return (await (await fetch('/notice')).json()).record; } catch { return null; } }
async function positionLink() { try { return await (await fetch('/position-link')).json(); } catch (e) { return { ok: null, why: `the position link could not be asked (${e.message})` }; } }
async function read() {
  if (POOLFEE) return decidePoolFee(cfg, await core.readState(conn, { sha256hex, member, notice: await notice() }));
  if (FEE) return decideFee(cfg, await core.readState(conn, { sha256hex, member }));
  return decide(cfg, await core.readState(conn, { sha256hex, member, notice: await notice(), positionLink: await positionLink() }));
}

/** The same accounts and clock from the second RPC, and the computer's own clock: all must agree. */
async function crossCheck(index) {
  const keys = [new web3.PublicKey(cfg.addr.multisig), core.txPda(index), core.proposalPda(index), new web3.PublicKey('SysvarC1ock11111111111111111111111111111111')];
  const [a, b] = await Promise.all([conn.getMultipleAccountsInfo(keys, 'confirmed'), check.getMultipleAccountsInfo(keys, 'confirmed')]);
  for (let i = 0; i < 3; i++) {
    const x = a[i] ? Buffer.from(a[i].data).toString('hex') : null; const y = b[i] ? Buffer.from(b[i].data).toString('hex') : null;
    if (x !== y) return `the two RPCs disagree about ${keys[i].toBase58()}`;
  }
  const t = (acc) => Number(Buffer.from(acc.data).readBigInt64LE(32));
  if (Math.abs(t(a[3]) - t(b[3])) > 120) return 'the two RPCs give clocks more than two minutes apart';
  if (Math.abs(t(a[3]) - Date.now() / 1000) > 600) return "the network's clock and this computer's are more than ten minutes apart";
  return null;
}
function render() {
  $('who').textContent = member ? `connected: ${member}` : '';
  $('connect').hidden = !!member; $('disconnect').hidden = !member;
  const d = last;
  $('lines').innerHTML = !d ? '<li>Not read yet.</li>' : d.lines.map((l) => `<li class="${l.ok ? 'ok' : 'stop'}">${l.ok ? 'OK' : 'STOP'}: ${esc(l.w)}</li>`).join('');
  const act = $('act');
  if (!okNet) { act.innerHTML = '<div class="halt">STOP: this pack is not for this network.</div>'; return; }
  if (otherTab) { act.innerHTML = '<div class="halt">STOP: this page is open in another tab. Close every other tab of it, then reload this one.</div>'; return; }
  if (!d) { act.innerHTML = ''; return; }
  const words = { propose: `Sign: create the ${FEE || POOLFEE ? 'fee' : 'tier'} proposal and approve it`, approve: `Approve proposal #${d.index}`, execute: `EXECUTE proposal #${d.index}` };
  if (d.action === 'done' && POOLFEE) act.innerHTML = '<div class="ready">ALREADY DONE: every fee setting of this proposal charges the new fee. Nothing to sign. Run 8-verify-pool-fee.mjs.</div>';
  else if (d.action === 'done') act.innerHTML = FEE ? `<div class="ready">ALREADY DONE: fee tier ${FEE.index} charges ${pct(FEE.to)}. Nothing to sign. Run 8-verify-tier-fee.mjs.</div>`
    : '<div class="ready">ALREADY DONE: both fee tiers exist. Nothing to sign. Run 6-verify-tiers.mjs.</div>';
  else if (d.action) act.innerHTML = `<div class="ready">Ready. <button id="go">${words[d.action]}</button> <button id="again">Check again</button></div>`;
  else act.innerHTML = '<div class="halt">Nothing for this wallet to sign now. <button id="again">Check again</button></div>';
  if ($('go')) $('go').onclick = () => run(d.action);
  if ($('again')) $('again').onclick = refresh;
}
async function refresh() {
  try { last = await read(); } catch (e) { last = { action: null, lines: [{ ok: false, w: `UNREAD: the chain could not be read just now (${e.message}). Check again` }] }; }
  render();
}

// ---- one action: re-decide, simulate, sign, send, confirm ---------------------------------------
async function run(action) {
  if (busy) return; busy = true;
  try {
    const d = await read();
    if (d.action !== action) { last = d; render(); return log(`the chain changed since the last check: now ${d.action ?? 'nothing to do'}. Nothing was signed`); }
    const ms = await core.readMultisig(conn);
    const index = action === 'propose' ? ms.transactionIndex + 1 : d.index;
    const ixs = action === 'propose' ? core.proposeIxs(member, index) : action === 'approve' ? [core.approveIx(member, index)] : [core.executeIx(member, index)];
    if (provider()?.publicKey?.toBase58() !== member) { log('STOP: the wallet now shows another account than the one connected. Click Disconnect / switch wallet, then connect again. Nothing was signed'); return refresh(); }
    const disagree = await crossCheck(index);
    if (disagree) { log(`STOP: ${disagree}. Nothing was signed. Check again in a minute; if it stays, stop and ask`); return refresh(); }
    const sim = await core.simulate(conn, member, ixs);
    if (!sim.ok) { log(`STOP: the network says this would fail (${JSON.stringify(sim.err)}). Nothing was signed. Last lines: ${sim.logs.slice(-3).join(' | ')}`); return refresh(); }
    if (POOLFEE && action === 'execute') {
      // The network's own working-out of the execute: each fee setting as it would be after it.
      // Only its trade fee may differ from now, and it must be the new fee.
      const keys = core.changedSettings();
      const now = (await conn.getMultipleAccountsInfo(keys, 'confirmed')).map((a) => (a ? Buffer.from(a.data) : null));
      const seen = await core.simulate(conn, member, ixs, keys);
      const wrong = !seen.ok ? `the network says the execute would fail (${JSON.stringify(seen.err)})` : feeEffectProblem(cfg, now, seen.after);
      if (wrong) { log(`STOP: ${wrong}. Nothing was signed`); return refresh(); }
    }
    log(`the network worked it out without sending: it would succeed${action !== 'execute' ? '' : POOLFEE ? ` and set ${POOLFEE.map((c) => `${settingName(c)}'s fee to ${pct(c.to)}`).join(', ')}, and nothing else` : FEE ? ` and set tier ${FEE.index}'s fee to ${pct(FEE.to)}` : ' and make both tiers'}`);
    // Asks for only the compute the network's working-out used (plus a margin), at cfg.cuPrice.
    const { vtx, lastValidBlockHeight } = await core.txFor(conn, member, ixs, sim.units);
    const signed = await provider().signTransaction(vtx);
    if (!Buffer.from(signed.message.serialize()).equals(Buffer.from(vtx.message.serialize()))) { log('STOP: your wallet changed the transaction before signing it. Nothing was sent'); return refresh(); }
    const resend = (c) => (raw) => c.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
    const r = await land({
      raw: signed.serialize(),
      first: (raw) => conn.sendRawTransaction(raw, { skipPreflight: false }),
      again: [resend(conn), resend(check)],
      status: async (sig) => (await conn.getSignatureStatuses([sig])).value[0],
      height: () => conn.getBlockHeight('confirmed'),
      lastValidBlockHeight,
      sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
      log,
    });
    if (r.outcome === 'late') log('NOT SENT: the transaction\'s time ran out while your wallet was signing it, so nothing was sent and nothing was spent. Check again, then sign again');
    else if (r.outcome === 'failed') log(`FAILED: ${JSON.stringify(r.err)}. Only the network fee was spent: check again`);
    else if (r.outcome === 'confirmed') log({ propose: `Done: proposal #${index} is created and you approved it.`, approve: `Done: you approved proposal #${index}.`, execute: `Done: proposal #${index} is EXECUTED. Run ${POOLFEE ? '8-verify-pool-fee.mjs' : FEE ? '8-verify-tier-fee.mjs' : '6-verify-tiers.mjs'}.` }[action]);
    else log(`UNKNOWN: sent ${r.resends + 1} times, and its time ran out with no answer. It does not mean it failed. Do not sign again: check again`);
  } catch (e) { log(`stopped: ${e.message}. Check again before anything else`); } finally { busy = false; }
  await refresh();
}

await refresh();
