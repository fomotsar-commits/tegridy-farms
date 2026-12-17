// A poller that holds says it once per hold, not once per tick. A wallet mark (the wallet was
// asked, no answer yet) holds every surface the way a sent swap does, so it is said once too.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('wagmi', () => ({ usePublicClient: () => undefined }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { useSwapHold } from './useSwapHold';

let n = 0;
let wallet: `0x${string}`;
beforeEach(() => {
  localStorage.clear();
  n += 1;
  wallet = `0x${n.toString(16).padStart(40, 'e')}`;
});

const sentNote = (hash: string) =>
  localStorage.setItem(`tegridy:swap-pending:v1:1:${wallet}:${hash}`, JSON.stringify({ hash, nonce: 5, what: '1 ETH for TOWELI', sentAt: Date.now() }));
/** Another surface presses and its wallet is asked: the poller sees the mark. */
function askFromAnotherSurface(what: string) {
  const asker = renderHook(() => useSwapHold({ chainId: 1, wallet }));
  act(() => asker.result.current.sender(what).asking());
  return asker;
}

describe('tellOnce', () => {
  it('says a sent swap once, and a later one when it comes', () => {
    const poller = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    expect(poller.result.current.tellOnce(), 'control: nothing is held, so nothing is said').toBe(false);
    act(() => sentNote(`0x${'a'.repeat(64)}`));
    expect(poller.result.current.tellOnce()).toBe(true);
    expect(poller.result.current.tellOnce(), 'the next poll said it again').toBe(false);
    act(() => sentNote(`0x${'b'.repeat(64)}`));
    expect(poller.result.current.tellOnce(), 'a second swap was not said').toBe(true);
    expect(poller.result.current.tellOnce()).toBe(false);
  });

  it('says a hold that is only a wallet mark once, and another mark when it comes', () => {
    const poller = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    askFromAnotherSurface('1 ETH for TOWELI');
    expect(poller.result.current.holdsNow(), 'control: the mark holds the poller').toBe(true);
    expect(poller.result.current.tellOnce(), 'a held poller said nothing about a wallet mark').toBe(true);
    expect(poller.result.current.tellOnce(), 'the next poll said it again').toBe(false);
    askFromAnotherSurface('2 ETH for TOWELI');
    expect(poller.result.current.tellOnce(), 'a second mark was not said').toBe(true);
    expect(poller.result.current.tellOnce()).toBe(false);
  });
});
