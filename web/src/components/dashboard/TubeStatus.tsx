import { useId } from 'react';
import mtaLogo from '../../assets/dashboard/mta-logo.svg';
import roundel from '../../assets/dashboard/tfl-roundel.png';
import { BULLETS_PER_ROW, groupLines } from '../../dashboard/lineStatus';
import type { LineStatusItem, TubeStatusProps } from '../../dashboard/props';
import { useT } from '../../i18n/translate';
import { FALLBACK_LINE_COLOURS, LINE_COLOURS } from './icons';
import { SubwayBullet } from './SubwayText';

const Swatch = ({ line }: Readonly<{ line: LineStatusItem }>) => (
  <span
    className="dashboard-line-swatch"
    title={line.name}
    style={{ background: (LINE_COLOURS[line.id] ?? FALLBACK_LINE_COLOURS)[0] }}
  />
);

/** The Tube status panel's rows are this tall (and its heading as tall as the notice board's). */
export const LINE_ROW_HEIGHT = 34;

/**
 * Every line's status, at the bottom of the rail under the notices. On the Tube, in TfL's colours and Johnston: a line
 * with something wrong is named on its own row; quiet lines sharing a status are one row of their colours, at the
 * bottom. On New York's subway, in Helvetica: a column of each status's lines' bullets, wrapping onto more rows, and a
 * column of the statuses.
 */
export default function TubeStatus({ network, lines }: Readonly<TubeStatusProps>) {
  const t = useT();
  const titleId = useId();
  const subway = network === 'subway';
  return (
    <section
      className={`dashboard-notices ${subway ? 'dashboard-subway-status' : 'dashboard-tube-status'}`}
      aria-labelledby={titleId}
    >
      <h2 className="dashboard-eyebrow" id={titleId}>
        {subway ? (
          <img className="dashboard-eyebrow-mta" src={mtaLogo} alt="" />
        ) : (
          <img className="dashboard-eyebrow-roundel" src={roundel} alt="" />
        )}
        {t(subway ? 'dashboard.subway_status' : 'dashboard.tube_status')}
      </h2>
      <ul className="dashboard-line-list">
        {groupLines(lines, network).map(group => {
          const [only] = group.lines;
          const names = group.lines.map(line => line.name).join(', ');
          if (subway) {
            const rows = Math.ceil(group.lines.length / BULLETS_PER_ROW);
            return (
              <li
                key={group.key}
                className="dashboard-line"
                data-health={group.health}
                style={{ gridRow: `span ${String(rows)}` }}
              >
                <span className="dashboard-status-bullets" role="img" aria-label={names}>
                  {group.lines.map(line => (
                    <SubwayBullet key={line.id} route={line.id} />
                  ))}
                </span>
                <span className="dashboard-line-status">{group.status}</span>
              </li>
            );
          }
          return (
            <li key={group.key} className="dashboard-line" data-health={group.health}>
              {only && group.lines.length === 1 ? (
                <>
                  <Swatch line={only} />
                  <span className="dashboard-line-name">{only.name}</span>
                </>
              ) : (
                <span className="dashboard-line-swatches" role="img" aria-label={names}>
                  {group.lines.map(line => (
                    <Swatch key={line.id} line={line} />
                  ))}
                </span>
              )}
              <span className="dashboard-line-status">{group.status}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
