import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { VehiclePin } from './VehiclePin';

describe("a parked vehicle's pin", () => {
  it('stands with the tip of its point on where it is: its box 26 by 34, from 13 left and 34 above', () => {
    const { container } = render(
      <VehiclePin className="bikes-vehicle" fill="#f46b63" ring="#fff" at={{ x: 100, y: 200 }} />
    );
    const pin = container.querySelector('svg.bikes-vehicle');
    expect(pin).toHaveAttribute('width', '26');
    expect(pin).toHaveAttribute('height', '34');
    expect(pin).toHaveAttribute('viewBox', '0 0 26 34');
    expect(pin?.getAttribute('style')).toBe('translate: 87px 166px;');
  });

  it('scales its shape to a bigger size, as on the Bikes tab, its point still on where it is', () => {
    const { container } = render(
      <VehiclePin
        className="bikes-vehicle"
        fill="#f46b63"
        ring="#fff"
        at={{ x: 100, y: 200 }}
        size={{ width: 32, height: 42 }}
      />
    );
    const pin = container.querySelector('svg.bikes-vehicle');
    expect(pin).toHaveAttribute('width', '32');
    expect(pin).toHaveAttribute('height', '42');
    expect(pin).toHaveAttribute('viewBox', '0 0 26 34');
    expect(pin?.getAttribute('style')).toBe('translate: 84px 158px;');
  });

  it("is a pin in its company's colour, ringed in its second, with a white dot in its head", () => {
    const { container } = render(<VehiclePin className="bikes-vehicle" fill="#6bc64a" ring="#111" />);
    const [line, shape] = container.querySelectorAll('path');
    expect(shape).toHaveAttribute('fill', '#6bc64a');
    expect(shape).toHaveAttribute('stroke', '#111');
    // The faint line round the ring, so a white ring shows on the map's cream, and is the same shape.
    expect(line).toHaveAttribute('fill', 'none');
    expect(line?.getAttribute('d')).toBe(shape?.getAttribute('d'));
    expect(container.querySelector('circle')).toHaveAttribute('fill', '#fff');
  });

  it('carries its beat for the waddle, beside its place', () => {
    const { container } = render(
      <VehiclePin className="bikes-vehicle" fill="#f46b63" ring="#fff" at={{ x: 100, y: 200 }} beat={0.25} />
    );
    const pin = container.querySelector<SVGSVGElement>('svg.bikes-vehicle');
    expect(pin?.style.getPropertyValue('--beat')).toBe('0.25');
    expect(pin?.style.translate).toBe('87px 166px');
  });

  it('is laid out where it is without a point to stand on, as in the legend', () => {
    const { container } = render(<VehiclePin className="bikes-vehicle" fill="#6bc64a" ring="#111" />);
    expect(container.querySelector('svg')?.getAttribute('style')).toBeNull();
  });
});
