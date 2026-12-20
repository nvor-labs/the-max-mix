import { SubwayBullet } from '../dashboard/SubwayText';

/** The lines that stop at a New York subway station, as their bullets: several stations can share a name. */
export default function StopLines({ lines }: Readonly<{ lines: readonly string[] }>) {
  return (
    <span className="stop-lines" role="img" aria-label={lines.join(', ')}>
      {lines.map(line => (
        <SubwayBullet key={line} route={line} />
      ))}
    </span>
  );
}
