import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { FALLBACK_LINE_COLOURS } from './icons';
import SubwayText, { SubwayBullet } from './SubwayText';

/** The text as drawn, with its bullets' words in angle brackets and its icons as "<icon>". */
function drawn(text: string) {
  const { container } = render(<SubwayText text={text} />);
  for (const bullet of container.querySelectorAll('.dashboard-status-bullet')) {
    bullet.replaceWith(`<${bullet.textContent}>`);
  }
  for (const icon of container.querySelectorAll('.dashboard-subway-icon')) icon.replaceWith('<icon>');
  return container.textContent;
}

describe('SubwayText', () => {
  it("draws the MTA's brackets as its bullets and icons", () => {
    expect(drawn('[B] and [6X] trains skip 7 Av')).toBe('<B> and <6> trains skip 7 Av');
    expect(drawn('Take the [shuttle bus icon] or the [accessibility icon] lift')).toBe(
      'Take the <icon> or the <icon> lift'
    );
  });

  it('leaves a bracket the MTA does not sign, or never closes, as written', () => {
    expect(drawn('Use [see map] for the [Q]')).toBe('Use [see map] for the <Q>');
    expect(drawn('The [Q] runs local [until 5am')).toBe('The <Q> runs local [until 5am');
    expect(drawn('No changes')).toBe('No changes');
  });
});

describe('SubwayBullet', () => {
  const bullet = (route: string) => render(<SubwayBullet route={route} />).container.firstElementChild as HTMLElement;

  it('marks an express, which is drawn as a diamond', () => {
    expect(bullet('6X')).toHaveAttribute('data-express', 'true');
    expect(bullet('6')).not.toHaveAttribute('data-express');
  });

  it('gives a line it does not know the fallback colour', () => {
    const [background, color] = FALLBACK_LINE_COLOURS;
    expect(bullet('ZZ')).toHaveStyle({ background, color });
    expect(bullet('6')).not.toHaveStyle({ background });
  });
});
