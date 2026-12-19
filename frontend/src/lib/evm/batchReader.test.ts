import { describe, expect, it, vi } from 'vitest';
import { readerFor } from './batchReader';

describe('readerFor', () => {
  it('asks the connected wallet for a batch by its id', async () => {
    const request = vi.fn().mockResolvedValue({ status: 200 });
    const read = readerFor({ getProvider: async () => ({ request }) })!;
    expect(await read('batch-1', 1)).toEqual({ status: 200 });
    expect(request).toHaveBeenCalledWith({ method: 'wallet_getCallsStatus', params: ['batch-1'] });
  });

  it('says nothing can be asked without a wallet, or when it has no provider', async () => {
    expect(readerFor(null)).toBeNull();
    await expect(readerFor({ getProvider: async () => undefined })!('x', 1)).rejects.toThrow();
  });
});
