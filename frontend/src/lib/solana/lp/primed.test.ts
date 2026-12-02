import { describe, expect, it } from 'vitest';
import { PRIMED_FOR_MS, primedOnce } from './primed';

describe('a read started early is taken once (answer forty §6 B)', () => {
  it('the first ask with its key takes it; the next ask reads anew', () => {
    const p = primedOnce<number>(() => 0);
    const read = Promise.resolve(7);
    p.put('BAYLA|pool', read);
    expect(p.take('BAYLA|pool')).toBe(read);
    expect(p.take('BAYLA|pool')).toBeNull();
  });

  it('another key never takes it', () => {
    const p = primedOnce<number>(() => 0);
    p.put('BAYLA|pool', Promise.resolve(7));
    expect(p.take('BIGBRAIN|pool')).toBeNull();
    expect(p.take('BAYLA|pool')).not.toBeNull();
  });

  it('too old to take: read anew', () => {
    let now = 0;
    const p = primedOnce<number>(() => now);
    p.put('BAYLA|pool', Promise.resolve(7));
    now = PRIMED_FOR_MS;
    expect(p.take('BAYLA|pool')).toBeNull();
  });

  it('a read that failed is still the answer to the ask that takes it, and is never left unhandled', async () => {
    const p = primedOnce<number>(() => 0);
    p.put('BAYLA|pool', Promise.reject(new Error('503')));
    await Promise.resolve();
    await expect(p.take('BAYLA|pool')).rejects.toThrow('503');
  });
});
