// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { hideTyped } from './typed.ts';

describe('hideTyped', () => {
  it.each([
    [
      'an email',
      [
        'max.power@example.com',
        'max.power @ example.com',
        'max at example dot com',
        'max (at) example.com',
        'max at example.com',
        'max.power, gmail dot com',
        'max＠example'
      ]
    ],
    [
      'a code',
      [
        'it is 604318',
        '604, 318',
        '604 - 318',
        '6043 18',
        '604/318',
        '604–318',
        '6 0 4 3 1 8',
        'six oh four, three one 8'
      ]
    ],
    ['a postcode', ['se172pu', 'SE17 2PU', 'SE 17 2PU', 'SE17, 2PU', 'SE17 2 PU', 'SE17.2PU', 'n1c-4ag', 'GIR 0AA']],
    ['a position', ['51.48471, -0.09192', '51,48471 -0,09192', '51°29′05″N', '9C3XFWM5+VF']],
    ['a link', ['https://maps.app.goo.gl/x', 'maps.app.goo.gl/AbCd']],
    ['an address', ['I live at 12 Westmoreland Road', 'Flat 4, 12b Old Kent Rd', '221b Baker St', '7 Primrose Hill']],
    ['a key', ['spak_Q7vZk2', 'spak_Q7vZk2 mR9xT4bN8', 'Q7vZk2mR9xT4bN8wLc3J']],
    ['a password', ['my password is hunter', 'PIN: 1234', 'password hunter22', 'hunter22 is my password']]
  ])('hides all of what has %s in it, however it is written', (_, typed) => {
    for (const words of typed) expect(hideTyped(words), words).toMatch(/^\[They typed something/);
  });

  it('passes on an answer that she offered, whatever is in it, and not what was typed beside it', () => {
    const offered = new Set(['35, Westmoreland Road', 'Buses 12, 35, 40']);
    for (const words of [...offered, 'Buses 12, 35, 40\nhurry up']) expect(hideTyped(words, offered)).toBe(words);
    expect(hideTyped('35, Westmoreland Road')).not.toContain('Westmoreland');
    expect(hideTyped('Buses 12, 35, 40\n604\n318', offered)).not.toContain('318');
  });

  it.each([
    'Yes, same one',
    'Tube, or the 12, 35 and 148',
    'I get the 35 at Walworth Road',
    '35 along Walworth Road',
    'The 4 goes to Primrose Hill',
    'I start work at 10 am',
    'my 35 is late',
    'at 12 or so',
    'it is 2 minutes down the road',
    'I leave at 8 on the dot',
    'my password is wrong',
    'Elephant & Castle',
    'it has been 10 minutes and nothing came',
    'the code is wrong',
    'I have no password for Spotify',
    'Where do I look at?',
    'Jeg bor i Oslo, 0154',
    'To your earlier words, "Is Galaxy S31 your phone?": Yes'
  ])('passes on “%s”', words => {
    expect(hideTyped(words)).toBe(words);
  });
});
