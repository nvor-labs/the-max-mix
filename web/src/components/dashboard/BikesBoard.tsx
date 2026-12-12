import { House, Scooter } from 'lucide-react';
import { lazy, Suspense, useId, useLayoutEffect, useRef, useState } from 'react';
import { fitCamera, projector } from '../../bikes/camera';
import { topDown } from '../../bikes/pins';
import type { BikesBoardProps } from '../../dashboard/props';
import { useT } from '../../i18n/translate';
import { VehiclePin } from '../bikes/VehiclePin';

const ScooterMap = lazy(() => import('../bikes/ScooterMap'));

/**
 * The room the map keeps inside its edges round what it fits: a scooter's pin's half (13) and a little more at the
 * sides, a little at the bottom, which the pins stand on, and home's pin (46 above its point, a scooter's 34) at the top.
 */
const PADDING = { top: 60, right: 24, bottom: 24, left: 24 };

/**
 * The scooters card, a board along the bottom after the stops': a map round home, in the Bikes tab's toy-town style,
 * zoomed to fit home and the three scooters nearest it, each a pin in its company's colours. No counts, minutes or
 * routes: the neighbourhood is home's, and the map only shows where the nearest ones are. Its heading turns in and out
 * of its place like a stop's board's, and the map, one block, fades. Without a map extract (`tiles`) or WebGL, the pins
 * and home stand on the plain ground, where they would be on the map. With `onOpen`, a tap anywhere on it opens the
 * Bikes tab.
 */
export default function BikesBoard({ home, scooters, stale, tiles = null, onOpen }: Readonly<BikesBoardProps>) {
  const id = useId();
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  // The map's size, kept while the Dashboard is hidden and its box measures nothing.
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

  const camera = fitCamera([home, ...scooters], size, PADDING);
  const project = projector(camera.center, camera.zoom, { ...size, left: 0, top: 0 });
  const homeAt = project(home);
  return (
    <section className="dashboard-board dashboard-bikes" aria-labelledby={`${id}-title`}>
      <div className="dashboard-board-head">
        <span className="dashboard-bikes-mark" aria-hidden="true">
          <Scooter className="lucide" />
        </span>
        <h2 id={`${id}-title`}>{t('bikes.scooters_nearby')}</h2>
        <span className="dashboard-bikes-nearest">{t('bikes.nearest', { count: scooters.length })}</span>
      </div>
      <div ref={ref} className="dashboard-board-block dashboard-bikes-place" aria-hidden="true">
        {tiles && size.width > 0 && (
          <Suspense fallback={null}>
            <ScooterMap tiles={tiles} camera={camera} {...size} />
          </Suspense>
        )}
        {size.width > 0 && (
          <div className="dashboard-bikes-pins" data-stale={stale || undefined}>
            {/* Under the scooters, unlike on the Bikes tab: the card is for them, so home never hides one by the door. */}
            <span className="dashboard-bikes-home" style={{ translate: `${String(homeAt.x)}px ${String(homeAt.y)}px` }}>
              <House />
            </span>
            {topDown(scooters.map(scooter => ({ scooter, ...project(scooter) }))).map(({ scooter, x, y }) => (
              <VehiclePin
                key={scooter.key}
                className="dashboard-bikes-scooter"
                fill={scooter.fill}
                ring={scooter.ring}
                at={{ x, y }}
              />
            ))}
          </div>
        )}
      </div>
      {onOpen && (
        <button type="button" className="dashboard-bikes-open" aria-label={t('bikes.open')} onClick={onOpen} />
      )}
    </section>
  );
}
