import { describe, expect, it } from 'vitest';
import { fxTierFor, type FxEnv } from './fx';

const desktop: FxEnv = {
  reducedMotion: false,
  saveData: false,
  coarsePointer: false,
  shortSide: 900,
  cores: 12,
  memoryGb: 16,
};

describe('fxTierFor: how much light and motion a device gets', () => {
  it('a capable computer gets everything', () => {
    expect(fxTierFor(desktop)).toBe('full');
  });

  it('reduced motion turns every effect off, whatever the machine', () => {
    expect(fxTierFor({ ...desktop, reducedMotion: true })).toBe('off');
  });

  it('Save-Data turns every effect off', () => {
    expect(fxTierFor({ ...desktop, saveData: true })).toBe('off');
  });

  it('a phone, held either way, gets the CSS-only tier', () => {
    expect(fxTierFor({ ...desktop, coarsePointer: true, shortSide: 390 })).toBe('lite');
  });

  it('a tablet (touch, short side 768 or more) gets everything', () => {
    expect(fxTierFor({ ...desktop, coarsePointer: true, shortSide: 820, cores: 8, memoryGb: 8 })).toBe('full');
  });

  it('a small machine (four cores, or 4 GB) gets the CSS-only tier', () => {
    expect(fxTierFor({ ...desktop, cores: 4 })).toBe('lite');
    expect(fxTierFor({ ...desktop, memoryGb: 4 })).toBe('lite');
  });

  it('a browser that does not say its cores or memory is not marked down for it', () => {
    expect(fxTierFor({ ...desktop, cores: 0, memoryGb: null })).toBe('full');
  });
});
