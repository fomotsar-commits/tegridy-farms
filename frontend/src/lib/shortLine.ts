/** The most words a line keeps in view whole; a longer one folds (owner, 2026-12-15: minimal words, the rest in a drop-down). */
export const IN_VIEW_WORDS = 12;

const count = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * The line a longer text folds under: its own first sentence when that is short, else its first words.
 * Null when the whole of it is short enough to stay in view. For text this site did not write or does not
 * know (a program's refusal, a builder's notice): a known one has words of its own (lib/solana/lp/shortWords.ts).
 */
export function shortLine(text: string, most = IN_VIEW_WORDS): string | null {
  const whole = text.trim();
  if (count(whole) <= most) return null;
  // A sentence ends at ". ", "! " or "? " before a capital, so "0.25 SOL" and "e.g. " do not end one.
  const first = whole.match(/^.+?[.!?](?=\s+[A-Z“"])/s)?.[0];
  if (first && count(first) <= most) return first.replace(/\.$/, '');
  return `${whole.split(/\s+/).slice(0, most - 2).join(' ').replace(/[,;:.]$/, '')}…`;
}
