import { House, X, Zap } from 'lucide-react';
import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { docksZoom, projector } from '../bikes/camera';
import type { MapTiles } from '../bikes/mapTiles';
import { homeStem, STATION_ROOM, stationClearOf, TAB_VEHICLE_PIN, topDown, vehicleClearOf } from '../bikes/pins';
import type { BikesTabProps, BikeTabStation } from '../dashboard/props';
import { useChangeCount } from '../hooks/useChangeCount';
import { useT } from '../i18n/translate';
import './bikes/bikes.css';
import { VehiclePin } from './bikes/VehiclePin';

const BikesMap = lazy(() => import('./bikes/BikesMap'));

/**
 * Where the screen counts as beginning: below the tab bar's capsule (12px from the top, 64px tall) and a margin. The map
 * centres home in what's below it, and no pin is drawn above it.
 */
const BAR_INSET = 88;

/**
 * Where in its waddle a pin is, from 0 to 1: the same for a station's or a vehicle's key every time, and spread across
 * them, so the pins waddle out of step with each other and hop one after another when a batch of counts comes in together.
 */
function beatOf(key: string): number {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 1009;
  return hash / 1009;
}

/**
 * `children` in a box that hops each time `value` changes, and not when it first shows. A change starts its box
 * afresh, and with it any box inside, which hops along without hopping for a change of its own.
 */
function Hopping({ value, className, children }: Readonly<{ value: number; className: string; children: ReactNode }>) {
  const changes = useChangeCount(value);
  return (
    <span key={changes} className={className} data-hop={changes > 0 || undefined}>
      {children}
    </span>
  );
}

/**
 * A station's pin, waddling on the spot: a bubble with its count (a cross when closed), with its e-bikes in a badge on
 * the corner when it has any. The bubble hops when its count changes, the badge when the e-bikes do.
 */
function StationPin({ station, x, y }: Readonly<{ station: BikeTabStation; x: number; y: number }>) {
  const style = { translate: `${String(x)}px ${String(y)}px`, '--beat': beatOf(station.key) } as CSSProperties;
  return (
    <div className="bikes-pin" data-level={station.level} style={style}>
      <Hopping value={station.count} className="bikes-pin-bubble">
        {station.level === 'closed' ? <X aria-hidden="true" /> : station.count}
        {station.ebikes > 0 && (
          <Hopping value={station.ebikes} className="bikes-pin-ebikes">
            <Zap aria-hidden="true" />
            {station.ebikes}
          </Hopping>
        )}
      </Hopping>
    </div>
  );
}

/**
 * The Bikes tab (design B, "toy town", of the Max Mix bike share canvas): a map round home in a toy style, with the
 * stations as bubbles of their counts, the vehicles parked away from them as pins in their companies' colours, and home
 * in the middle; and the systems' and the map's credits under it all. Without `tiles` (no map extract to read yet) the
 * pins stand on the plain ground, where they would be on the map. It stays mounted while other tabs show, so the map
 * isn't drawn again each time the tab comes back: while hidden its box measures nothing, which it keeps out of its size.
 */
export default function BikesView({ tab, tiles }: Readonly<{ tab: BikesTabProps; tiles: MapTiles | null }>) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth === 0 || element.clientHeight === 0) return;
      setSize({ width: element.clientWidth, height: element.clientHeight });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const view = { ...size, left: 0, top: BAR_INSET };
  const zoom = docksZoom(tab.home, tab.stations, view, STATION_ROOM);
  const project = projector(tab.home, zoom, view);
  const homeAt = project(tab.home);
  // Where the tab bar lies is left out, as if the screen began below it: no pin is drawn even partly under it.
  const stationsAt = tab.stations
    .map(station => ({ station, ...project(station) }))
    .filter(({ station, x, y }) => stationClearOf(BAR_INSET, { x, y, ebikes: station.ebikes }));
  const vehiclesAt = topDown(
    tab.vehicles
      .map(vehicle => ({ vehicle, ...project(vehicle) }))
      .filter(({ x, y }) => vehicleClearOf(BAR_INSET, { x, y }))
  );
  const stem = homeStem(
    homeAt,
    stationsAt.map(({ station, x, y }) => ({ x, y, ebikes: station.ebikes }))
  );
  const credits = [...tab.credits, ...(tiles ? [t('bikes.map_credit')] : [])];
  return (
    <div ref={ref} className="bikes-view" data-stale={tab.stale || undefined}>
      {tiles && size.height > 0 && (
        <Suspense fallback={null}>
          <BikesMap tiles={tiles} home={tab.home} zoom={zoom} padding={{ left: 0, top: BAR_INSET }} />
        </Suspense>
      )}
      {size.width > 0 && (
        <div className="bikes-pins" aria-hidden="true">
          {vehiclesAt.map(({ vehicle, x, y }) => (
            <VehiclePin
              key={vehicle.key}
              className="bikes-vehicle"
              fill={vehicle.fill}
              ring={vehicle.ring}
              at={{ x, y }}
              size={TAB_VEHICLE_PIN}
              beat={beatOf(vehicle.key)}
            />
          ))}
          {/*
            Under the stations, so home never hides the count of a dock by the door, its tail stretched into a longer
            arrow to rise clear of one; over the parked vehicles.
          */}
          <div
            className="bikes-pin bikes-home"
            data-stem={stem > 0 || undefined}
            style={
              {
                translate: `${String(homeAt.x)}px ${String(homeAt.y)}px`,
                '--beat': 0,
                '--stem': `${String(stem)}px`
              } as CSSProperties
            }
          >
            <span className="bikes-pin-bubble">
              <House aria-hidden="true" />
            </span>
          </div>
          {stationsAt.map(({ station, x, y }) => (
            <StationPin key={station.key} station={station} x={x} y={y} />
          ))}
        </div>
      )}
      {tab.brands.length > 0 && (
        <ul className="bikes-legend">
          {tab.brands.map(brand => (
            <li key={brand.id}>
              <VehiclePin className="bikes-vehicle" fill={brand.fill} ring={brand.ring} />
              {brand.logo ? <img className="bikes-legend-logo" src={brand.logo} alt={brand.name} /> : brand.name}
            </li>
          ))}
        </ul>
      )}
      {credits.length > 0 && <p className="bikes-credits">{credits.join(' · ')}</p>}
      {tab.closed && (
        <p className="bikes-closed">
          <span className="bikes-closed-mark" aria-hidden="true" />
          {t('bikes.closed', { name: tab.closed })}
        </p>
      )}
    </div>
  );
}
