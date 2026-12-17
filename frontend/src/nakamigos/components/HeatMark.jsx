import { HEAT_MARK, countsTowardHeat } from "../lib/heatMark";

/** The island's mark on a collection that counts toward heat, or nothing (lib/heatMark.js). */
export default function HeatMark({ collection, className }) {
  if (!countsTowardHeat(collection)) return null;
  return (
    <span className={`heat-mark ${className}`}>
      <i aria-hidden="true" />
      {HEAT_MARK}
    </span>
  );
}
