import type { CSSProperties } from 'react';
import { VEHICLE_PIN } from '../../bikes/pins';
import type { PinPoint } from '../../bikes/pins';

const { width, height } = VEHICLE_PIN;

/**
 * The pin's outline: a round head, 21 across, its centre 13 down, and straight sides from it to a point 31.5 down. The
 * rings drawn round it (a 3 pixel one, and a faint 1 pixel line outside that) make it 26 across and its point 34 down.
 */
const OUTLINE = 'M13 31.5 L4.355 18.959 A10.5 10.5 0 1 1 21.645 18.959 Z';

/**
 * A parked vehicle, on the Bikes tab's map and the scooters card's, and in the Bikes tab's legend: a map pin filled with
 * its company's colour, ringed in its second (white, unless its brand has one), a white dot in its head and a faint line
 * round it so a white ring shows on the map's cream. A pin, not a round dot: the map's round patches of grass would
 * pass for green ones. Given `at`, it stands with its point there, from its box's top left; without, it is laid out
 * where it is, at its own size unless `className` sizes it.
 */
export function VehiclePin({
  fill,
  ring,
  at,
  className
}: Readonly<{ fill: string; ring: string; at?: PinPoint; className: string }>) {
  const style: CSSProperties | undefined = at && {
    translate: `${String(at.x - width / 2)}px ${String(at.y - height)}px`
  };
  return (
    <svg
      className={className}
      width={width}
      height={height}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      style={style}
      aria-hidden="true"
    >
      <path d={OUTLINE} fill="none" stroke="#6e6250" strokeOpacity={0.4} strokeWidth={5} strokeLinejoin="round" />
      <path d={OUTLINE} fill={fill} stroke={ring} strokeWidth={3} strokeLinejoin="round" />
      <circle cx={13} cy={13} r={3.5} fill="#fff" />
    </svg>
  );
}
