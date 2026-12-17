import { useReducedMotion } from 'framer-motion';

interface PulseDotProps {
  color?: string;
  size?: number;
}

export function PulseDot({ color = '#22c55e', size = 8 }: PulseDotProps) {
  // R068: respect prefers-reduced-motion. The pulsing ring is decorative —
  // a static dot conveys the same "live" semantics for users who've opted out
  // of motion. Falls back to false on first render so tests don't depend on
  // the media query.
  const reduce = useReducedMotion();
  return (
    <span
      className="pulse-dot-container"
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size * 3,
        height: size * 3,
        flexShrink: 0,
      }}
    >
      {!reduce && (
        <span
          className="pulse-dot-ring"
          style={{
            position: 'absolute',
            width: size,
            height: size,
            borderRadius: '50%',
            border: `1.5px solid ${color}`,
            animation: 'pulse-ring 1.5s ease-out infinite',
          }}
        />
      )}
      {/* FX: a slow sweep of light in the dot's colour turns round it, inside its own box
          (styles/fx-charts-numbers.css). With the layer off it draws nothing. */}
      {!reduce && (
        <span
          aria-hidden="true"
          className="fx-charts-numbers-radar"
          style={{ position: 'absolute', inset: '15%', borderRadius: '50%', pointerEvents: 'none', color }}
        />
      )}
      <span
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          backgroundColor: color,
          boxShadow: `0 0 8px ${color}`,
          position: 'relative',
          zIndex: 1,
        }}
      />
    </span>
  );
}
