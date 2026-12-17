/** The HyperEVM screens' buttons, shared so every press looks the same. */
export const PRIMARY_BTN = 'w-full min-h-[48px] rounded-xl text-[14px] font-semibold text-white disabled:opacity-50';
export const PRIMARY_STYLE = { background: 'linear-gradient(135deg, #7c3aed, #6d28d9)' } as const;

/** The pools form's one last button, the size and colour it has on every network (components/swap/LiquidityTab.tsx). */
export const CTA = 'w-full btn-primary min-h-[52px] text-[15px] font-extrabold rounded-xl disabled:opacity-40';

/** A deadline `minutes` from now, in seconds, for a transaction the wallet signs now. */
export function deadlineIn(minutes: number): bigint {
  return BigInt(Math.floor(Date.now() / 1000) + minutes * 60);
}
