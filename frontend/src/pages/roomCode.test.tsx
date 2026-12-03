// The earn room's door waits for all the code its page draws before it enters the room (the train's second
// review, #1422). EarnPage draws its pool's panel, FarmPage, through SectionHost, and on a later page change
// that panel has no boundary of its own: a door that waited for EarnPage alone would enter the room and then
// suspend on FarmPage's code, so a change given up then would leave the room written under the old page.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { lazy, Suspense } from 'react';
import { act, render, screen } from '@testing-library/react';
import { BungalowDoor } from '../components/bungalow/BungalowDoor';
import { BUNGALOW_STORAGE_KEY, BUNGALOWS } from '../lib/bungalows';
import { markPageMounted, resetPageMountedForTests } from '../lib/pageMounted';
import { earnPageCode, earnRoomCode, farmPageCode } from './roomCode';

// EarnPage's code is here at once; FarmPage's only when the test lets it arrive.
const farm = vi.hoisted(() => {
  let arrive: () => void = () => undefined;
  const ready = new Promise<void>((r) => (arrive = r));
  return { ready, arrive: () => arrive() };
});
vi.mock('./EarnPage', () => ({ default: () => null }));
vi.mock('./FarmPage', async () => {
  await farm.ready;
  return { default: () => <p data-testid="farm">farm</p> };
});

const liveId = BUNGALOWS.find((b) => b.live && b.id !== 'toweli' && b.id !== 'bayla')!.id;

describe('the earn room’s code', () => {
  afterEach(() => {
    resetPageMountedForTests();
    localStorage.clear();
  });

  it('is its page and its pool’s panel: a change given up while the panel’s code loads leaves the room it found', async () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    markPageMounted();
    const Farm = lazy(farmPageCode);
    const view = render(
      <Suspense fallback={<p data-testid="old-page">old page</p>}>
        <BungalowDoor id={liveId} page={earnRoomCode}>
          <Farm />
        </BungalowDoor>
      </Suspense>,
    );
    // EarnPage's code is here; the panel's is not.
    await act(async () => void (await earnPageCode()));
    expect(screen.getByTestId('old-page')).toBeTruthy();
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY), 'the room was entered before the page could be drawn').toBe('bayla');
    // The change is given up; the panel's code arrives after.
    view.unmount();
    await act(async () => {
      farm.arrive();
      await farmPageCode();
    });
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe('bayla');
  });

  it('once both are here, the door enters the room and draws the panel', async () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    markPageMounted();
    farm.arrive();
    const Farm = lazy(farmPageCode);
    render(
      <Suspense fallback={<p data-testid="old-page">old page</p>}>
        <BungalowDoor id={liveId} page={earnRoomCode}>
          <Farm />
        </BungalowDoor>
      </Suspense>,
    );
    expect(await screen.findByTestId('farm')).toBeTruthy();
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe(liveId);
  });
});
