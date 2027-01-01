import { describe, expect, it } from 'vitest';
import type { SetupPhoneRequest, SetupStatus } from 'countdown-api';
import { POSITION_SAVED } from '../../../e2e/fake-wizard';
import { follow, START } from './guidedView';
import type { Event, GuidedView } from './guidedView';

const EMAIL: SetupPhoneRequest = { id: '9f2c4b7a1e6d8035', kind: 'spotify_email' };
const LOCATION: SetupPhoneRequest = { id: '0123456789abcdef', kind: 'location' };

const status = (more: Partial<SetupStatus> = {}): Event => ({
  type: 'status',
  status: { step: 'spotify', guided: true, ...more }
});
const waiting = (request: SetupPhoneRequest) => status({ phone_request: request });
/** What the phone shows once those have happened, in that order. */
function after(...events: Event[]): GuidedView {
  let view = START;
  for (const event of events) view = follow(view, event);
  return view;
}

describe('what the phone shows of a setup that Claude runs', () => {
  it('is asked for what waits, whatever the step, and for nothing when nothing does', () => {
    expect(START.request).toBeUndefined();
    for (const step of ['account', 'spotify', 'location', 'presence'] as const) {
      expect(after(status({ step, phone_request: EMAIL }))).toMatchObject({ isDone: false, request: EMAIL });
      expect(after(status({ step }))).toMatchObject({ isDone: false, request: null, arrived: null });
    }
  });

  it('takes a new request in place of the last, and drops one that is taken back', () => {
    expect(after(waiting(EMAIL), waiting(LOCATION)).request).toEqual(LOCATION);
    expect(after(waiting(EMAIL), status())).toMatchObject({ request: null, arrived: null });
  });

  it('says what it left arrived, until that has been said or something else is asked for', () => {
    const left = after(waiting(LOCATION), { type: 'left', id: LOCATION.id, saved: POSITION_SAVED });
    const arrived = { kind: 'location', saved: POSITION_SAVED };
    expect(left).toMatchObject({ request: null, arrived });
    // The status may be from before it was left.
    expect(follow(left, waiting(LOCATION))).toMatchObject({ request: null, arrived });
    expect(follow(left, status({ phone_answered: LOCATION.id }))).toMatchObject({ request: null, arrived });
    expect(follow(left, { type: 'said' })).toMatchObject({ request: null, arrived: null });
    expect(follow(left, waiting(EMAIL))).toMatchObject({ request: EMAIL, arrived: null });
  });

  it('takes the word of the server that one was answered', () => {
    expect(after(waiting(EMAIL), status({ phone_answered: EMAIL.id }))).toMatchObject({
      request: null,
      arrived: { kind: 'spotify_email', saved: null }
    });
    // Not one answered before this page was opened.
    expect(after(status({ phone_answered: EMAIL.id })).arrived).toBeNull();
  });

  it('says nothing of an answer to a request that another has replaced', () => {
    const view = after(waiting(EMAIL), waiting(LOCATION));
    expect(follow(view, { type: 'left', id: EMAIL.id, saved: null })).toBe(view);
  });

  it('is done once the setup has finished', () => {
    expect(after(waiting(EMAIL), status({ step: 'done' })).isDone).toBe(true);
  });
});
