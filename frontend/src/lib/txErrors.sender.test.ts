// The shared notices about one wallet's transaction, read while another wallet is on screen:
// they name the wallet that sent it, and never say "your wallet" to one that sent nothing.
// With no sender passed, every other page's words stay as they were.
import { describe, it, expect, vi } from 'vitest';
import { replacedStillShown, surfaceReplacedTx, surfaceUnconfirmedTx, unconfirmedStillShown } from './txErrors';

const SENT = `0x${'14'.repeat(32)}`;
const TOOK = `0x${'cc'.repeat(32)}` as const;
const SENDER = '0xAaaA...a11a';

function toastDouble() {
  return { warning: vi.fn(), dismiss: vi.fn() };
}
const said = (t: ReturnType<typeof toastDouble>) => t.warning.mock.calls.map(([title, o]) => `${title}: ${(o as { description: string }).description}`);

describe('the cancelled and replaced notices', () => {
  it.each([
    ['cancelled', `Transaction cancelled: 0x14141414…14141414 was cancelled in wallet ${SENDER}: an empty transaction (0xcccccccc…cccccccc) confirmed in its place, so what that wallet sent did not happen.`],
    ['replaced', `Transaction replaced: Wallet ${SENDER} replaced 0x14141414…14141414 with a different transaction (0xcccccccc…cccccccc), which confirmed in its place. What it sent did not happen as sent.`],
    ['unknown', `Transaction replaced: Another transaction from wallet ${SENDER} (0xcccccccc…cccccccc) confirmed in place of 0x14141414…14141414. If it was sped up, it went through; if it was cancelled or changed, it did not. Check it on the explorer before sending it again.`],
  ] as const)('%s, with a sender: names that wallet', (reason, words) => {
    const t = toastDouble();
    surfaceReplacedTx(t, { hash: SENT, replacement: { hash: TOOK, reason }, explorerUrl: 'https://etherscan.io/tx/x', sender: SENDER });
    expect(said(t)).toEqual([words]);
  });

  it.each([
    ['cancelled', 'Transaction cancelled: 0x14141414…14141414 was cancelled in your wallet: an empty transaction (0xcccccccc…cccccccc) confirmed in its place, so what you sent did not happen.'],
    ['replaced', 'Transaction replaced: Your wallet replaced 0x14141414…14141414 with a different transaction (0xcccccccc…cccccccc), which confirmed in its place. What you sent did not happen as sent.'],
    ['unknown', 'Transaction replaced: Another transaction from your wallet (0xcccccccc…cccccccc) confirmed in place of 0x14141414…14141414. If you sped it up, it went through; if you cancelled or changed it, it did not. Check it on the explorer before you send it again.'],
  ] as const)('%s, with no sender: the words every other page shows', (reason, words) => {
    const t = toastDouble();
    surfaceReplacedTx(t, { hash: SENT, replacement: { hash: TOOK, reason }, explorerUrl: 'https://etherscan.io/tx/x' });
    expect(said(t)).toEqual([words]);
  });
});

describe('an unconfirmed warning that is gone', () => {
  it.each([
    ['timed out', 'onAutoClose'],
    ['was closed', 'onDismiss'],
  ] as const)('one that %s no longer counts as on screen, so a wallet switch does not raise it again', (_, hook) => {
    const hash = `0x${hook === 'onAutoClose' ? '61' : '62'}${'0'.repeat(62)}`;
    const t = toastDouble();
    surfaceUnconfirmedTx(t, { hash, explorerUrl: 'https://etherscan.io/tx/x', repeatCost: 'a second one only costs gas.' });
    expect(unconfirmedStillShown(hash)).toBe(true);
    const [, shown] = t.warning.mock.calls[0]!;
    (shown as Record<string, () => void>)[hook]!();
    expect(unconfirmedStillShown(hash)).toBe(false);
  });
});

// The same for the cancelled and replaced notice: a switch re-words it while it is up, and never
// raises again one the visitor closed or that timed out.
describe('a cancelled notice that is gone', () => {
  it.each([
    ['timed out', 'onAutoClose'],
    ['was closed', 'onDismiss'],
  ] as const)('one that %s no longer counts as on screen, so a wallet switch does not raise it again', (_, hook) => {
    const hash = `0x${hook === 'onAutoClose' ? '63' : '64'}${'0'.repeat(62)}`;
    const t = toastDouble();
    surfaceReplacedTx(t, { hash, replacement: { hash: TOOK, reason: 'cancelled' }, explorerUrl: 'https://etherscan.io/tx/x' });
    expect(replacedStillShown(hash)).toBe(true);
    const [, shown] = t.warning.mock.calls[0]!;
    (shown as Record<string, () => void>)[hook]!();
    expect(replacedStillShown(hash)).toBe(false);
  });
});
