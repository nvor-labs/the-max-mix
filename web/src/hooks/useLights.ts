import { useCallback, useEffect, useRef, useState } from 'react';
import { configureLights, leaveFor, setLight, startLightsSignIn, watchLights } from '../lights/kiosk';
import type { Light, LightsStatus } from '../lights/kiosk';
import type { LightColour } from '../lights/presets';

/** A dragged brightness is sent this long after the finger last moved, so a drag is a few requests and not hundreds. */
const SEND_AFTER_MS = 150;
/**
 * What was asked for is shown this long, whatever the service reports meanwhile: a light takes a moment to change, and
 * its old state must not flash back.
 */
const ASKED_SHOWN_MS = 2500;

/** What a person asked a light to be. */
interface Asked {
  on: boolean;
  brightness: number | null;
  colour?: LightColour;
}

export interface Lights {
  /** Where the lights stand, with what was just asked for already shown; null when the kiosk has no lights. */
  status: LightsStatus | null;
  /** Turns a light on or off, on at a brightness in percent (0 turns it off), or on in a colour. */
  change: (light: Light, change: { on: boolean } | { brightness: number } | { colour: LightColour }) => void;
  /** Leaves the app for Home Assistant's login page, which comes back to the app once the login is done. */
  signIn: () => void;
}

function signIn(): void {
  void startLightsSignIn().then(url => {
    if (url !== null) leaveFor(url);
  });
}

/**
 * What of the config the lights depend on: whether there is one (someone owns the kiosk) and its `lights` section,
 * which is all the service reads from it. Null without a config.
 */
function lightsPart(config: unknown): string | null {
  return typeof config === 'object' && config !== null
    ? JSON.stringify((config as { lights?: unknown }).lights ?? null)
    : null;
}

/**
 * The kiosk's lights, while `enabled` (on the kiosk): the service is told where the config is, again whenever
 * `config` gains or loses its lights or they change (the owner may have changed them), and followed while the config
 * has lights. A change to the rest of the config (the brightness, the look) keeps the lights followed as they are.
 */
export function useLights(enabled: boolean, config: unknown): Lights {
  const [status, setStatus] = useState<LightsStatus | null>(null);
  const [asked, setAsked] = useState<Record<string, Asked>>({});
  const timersRef = useRef(
    new Map<
      string,
      {
        send?: ReturnType<typeof setTimeout>;
        show?: ReturnType<typeof setTimeout>;
        /** A dragged brightness that has not been sent yet. */
        brightness?: number | undefined;
      }
    >()
  );
  const lights = lightsPart(config);

  useEffect(() => {
    if (!enabled) return;
    let isCurrent = true;
    let stop: (() => void) | undefined;
    void configureLights().then(first => {
      if (!isCurrent) return;
      setStatus(first);
      if (first && first.state !== 'off') stop = watchLights(setStatus);
    });
    return () => {
      isCurrent = false;
      stop?.();
    };
  }, [enabled, lights]);

  useEffect(() => {
    const held = timersRef.current;
    return () => {
      for (const { send, show } of held.values()) {
        clearTimeout(send);
        clearTimeout(show);
      }
    };
  }, []);

  const change = useCallback<Lights['change']>((light, wanted) => {
    let next: Asked;
    if ('on' in wanted) next = { on: wanted.on, brightness: wanted.on ? light.brightness : null };
    else if ('colour' in wanted) next = { on: true, brightness: light.brightness, colour: wanted.colour };
    else next = { on: wanted.brightness > 0, brightness: wanted.brightness > 0 ? wanted.brightness : null };
    setAsked(current => ({ ...current, [light.id]: { ...current[light.id], ...next } }));
    const held = timersRef.current.get(light.id) ?? {};
    timersRef.current.set(light.id, held);
    clearTimeout(held.send);
    clearTimeout(held.show);
    if ('brightness' in wanted) held.brightness = next.brightness ?? undefined;
    const send = () => {
      // With whatever is tapped while a drag waits to be sent goes its brightness, unless the light is turned off.
      const { brightness } = held;
      held.brightness = undefined;
      setLight(light.id, next.on, {
        ...(next.on && brightness !== undefined && { brightness }),
        ...('colour' in wanted && { colour: wanted.colour })
      });
    };
    // A drag is sent once it rests; a tap at once.
    if ('brightness' in wanted) held.send = setTimeout(send, SEND_AFTER_MS);
    else send();
    held.show = setTimeout(() => {
      setAsked(current => Object.fromEntries(Object.entries(current).filter(([id]) => id !== light.id)));
    }, ASKED_SHOWN_MS);
  }, []);

  const shown = status && {
    ...status,
    lights: status.lights.map(light => ({ ...light, ...asked[light.id] }))
  };
  return { status: enabled ? shown : null, change, signIn };
}
