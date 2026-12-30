import { useId } from 'react';
import type { ReactNode } from 'react';

/** One reading: its name, what it is now, and whether that is something to look into. */
export type DebugReading = readonly [label: string, value: string, isWrong?: boolean];

/** A part of the console under a heading that names it, with the buttons that act on it (`actions`) beside the heading. */
export function DebugSection({
  id,
  title,
  actions,
  className = '',
  children
}: Readonly<{ id: string; title: string; actions?: ReactNode; className?: string; children?: ReactNode }>) {
  return (
    <section aria-labelledby={id} className={`debug-section ${className}`}>
      <div className="debug-section-heading">
        <h3 id={id}>{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Readings, one to a line. */
export function DebugReadings({ readings }: Readonly<{ readings: readonly DebugReading[] }>) {
  return (
    <dl className="debug-readings">
      {readings.map(([label, value, isWrong = false]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className={isWrong ? 'debug-reading-wrong' : undefined}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Something that is on or off, with a line under it when its name doesn't say enough. */
export function DebugCheckbox({
  label,
  note,
  isOn,
  onChange
}: Readonly<{ label: string; note?: string; isOn: boolean; onChange: (isOn: boolean) => void }>) {
  const id = useId();
  return (
    <label className="debug-checkbox">
      <input
        type="checkbox"
        checked={isOn}
        onChange={event => onChange(event.target.checked)}
        aria-labelledby={id}
        aria-describedby={note && `${id}-note`}
      />
      <span>
        <span id={id}>{label}</span>
        {note && <small id={`${id}-note`}>{note}</small>}
      </span>
    </label>
  );
}

/** A few options in a bar, one of them picked. */
export function DebugChoice<T extends string>({
  label,
  options,
  value,
  onChange
}: Readonly<{
  label: string;
  options: readonly (readonly [id: T, label: string])[];
  value: T;
  onChange: (value: T) => void;
}>) {
  return (
    <div className="debug-choice" role="group" aria-label={label}>
      {options.map(([id, name]) => (
        <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>
          {name}
        </button>
      ))}
    </div>
  );
}
