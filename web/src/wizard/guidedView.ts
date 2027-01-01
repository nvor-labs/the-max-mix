// What the phone shows of a setup that Claude runs, from what the server says: the one thing it is asked for, and
// nothing else. That has no order, so the setup's step says nothing here but that it is done. Once the phone has left
// what was asked for, it says so for a moment.
import type { SetupPhoneRequest, SetupSaved, SetupStatus } from 'countdown-api';

/** What the phone has just left: what was asked for, and for a location, what was saved of it. */
export interface Arrived {
  kind: SetupPhoneRequest['kind'];
  saved: SetupSaved | null;
}

export interface GuidedView {
  isDone: boolean;
  /** What the phone is asked for now: null for nothing, undefined until the server has said. */
  request: SetupPhoneRequest | null | undefined;
  /** What arrived, until it has been said for a moment or something else is asked for. */
  arrived: Arrived | null;
  /** The request the phone left last, by its id: a status from before that may still have it waiting. */
  left: string | null;
}

export const START: GuidedView = { isDone: false, request: undefined, arrived: null, left: null };

export type Event =
  /** The server said where the setup stands. */
  | { type: 'status'; status: SetupStatus }
  /** The phone left what the request `id` asked for. */
  | { type: 'left'; id: string; saved: SetupSaved | null }
  /** What arrived has been said for long enough. */
  | { type: 'said' };

export function follow(view: GuidedView, event: Event): GuidedView {
  switch (event.type) {
    case 'status': {
      const { step, phone_request: waiting, phone_answered: answered } = event.status;
      const isDone = step === 'done';
      if (waiting && waiting.id !== view.left) return { ...view, isDone, request: waiting, arrived: null };
      // Answered, though the phone never heard so: the server's answer to it was lost.
      const arrived =
        view.request && view.request.id === answered ? { kind: view.request.kind, saved: null } : view.arrived;
      return { ...view, isDone, request: null, arrived };
    }
    case 'left': {
      // One that another has taken the place of is no news.
      return view.request?.id === event.id
        ? { ...view, request: null, arrived: { kind: view.request.kind, saved: event.saved }, left: event.id }
        : view;
    }
    case 'said': {
      return { ...view, arrived: null };
    }
  }
}
