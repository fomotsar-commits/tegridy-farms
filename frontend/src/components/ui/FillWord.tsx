import type { CSSProperties } from 'react';

/**
 * A word filled like a glass (owner's pick 28, 2026-12-16): the level is a real share, 0 to 1, and the
 * words beside it say of what. With no level read, the word stands whole: never drawn empty for a read
 * that failed. One text node, so it reads and copies as the word it is (styles/play.css, `.fillw`).
 */
export function FillWord({ text, level, className = '' }: { text: string; level: number | null; className?: string }) {
  const read = level !== null && Number.isFinite(level);
  const at = read ? Math.max(0, Math.min(1, level)) : 0;
  return (
    <span
      className={`${read ? 'fillw ' : ''}${className}`.trim() || undefined}
      data-echo={text}
      data-fill={read ? (at >= 1 ? 'full' : at <= 0 ? 'empty' : 'part') : undefined}
      style={read ? ({ '--fill': at } as CSSProperties) : undefined}
    >
      {text}
    </span>
  );
}
