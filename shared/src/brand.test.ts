import { describe, expect, it } from 'vitest';
import { cleanBrandName, FRIEND_NAMES, friendName, kioskNameFor, MAX_BRAND_NAME } from './brand.ts';

describe('friendName', () => {
  it("names a friend's kiosk by the number its host name ends in", () => {
    expect(friendName('the-max-mix-101')).toBe('The Norbeats');
    expect(friendName('THE-MAX-MIX-102')).toBe('Empire State of Mix');
  });

  it('leaves every other host name without one', () => {
    for (const hostname of ['the-max-mix', 'the-max-mix-4', 'the-max-mix-max', 'the-max-mix-101x', 'kitchen-101']) {
      expect(friendName(hostname)).toBeUndefined();
    }
  });

  it('only lists names that fit', () => {
    for (const name of Object.values(FRIEND_NAMES)) {
      expect(cleanBrandName(name)).toBe(name);
      expect(name.length).toBeLessThanOrEqual(MAX_BRAND_NAME);
    }
  });
});

describe('cleanBrandName', () => {
  it('drops control characters and extra spaces, and cuts a long name', () => {
    const bell = '\u{7}';
    expect(cleanBrandName(`  Lucas${bell}   Loops \n`)).toBe('Lucas Loops');
    expect(cleanBrandName('x'.repeat(40))).toHaveLength(MAX_BRAND_NAME);
    expect(cleanBrandName('\n')).toBe('');
  });
});

describe('kioskNameFor', () => {
  it("gives a friend's kiosk its own name", () => {
    expect(kioskNameFor('the-max-mix-101')).toBe('The Norbeats');
  });

  it('names every other kiosk after its host name', () => {
    expect(kioskNameFor('the-max-mix-4')).toBe('The Max Mix 4');
    expect(kioskNameFor('The-Max-Mix-12')).toBe('The Max Mix 12');
    expect(kioskNameFor('the-max-mix-1e2f')).toBe('The Max Mix 1e2f');
    expect(kioskNameFor('the-max-mix')).toBe('The Max Mix');
    expect(kioskNameFor('')).toBe('The Max Mix');
  });

  it('keeps a host name that is not the-max-mix-<n> in brackets, within the longest name', () => {
    expect(kioskNameFor('kitchen-pi')).toBe('The Max Mix (kitchen-pi)');
    expect(kioskNameFor('a-very-long-host-name')).toBe('The Max Mix (a-very-lon)');
    expect(kioskNameFor(`the-max-mix-${'9'.repeat(20)}`)).toHaveLength(MAX_BRAND_NAME);
  });
});
