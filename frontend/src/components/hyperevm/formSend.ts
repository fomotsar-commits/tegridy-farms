import type { SendState, useHyperEvmSend } from './useHyperEvm';

export type Send = ReturnType<typeof useHyperEvmSend>;

/**
 * The section's one sender as one of its forms sees it. The wallet answers one question at a time, so `elsewhere` (why this
 * one may not send now: another form of this section is sending, or the last send was never answered) turns this one's
 * buttons off, and `state` is only what this form asked for.
 */
export type FormSend = Send & { elsewhere?: string | null };

export const sending = (s: SendState) => s.kind === 'wallet' || s.kind === 'mining';
