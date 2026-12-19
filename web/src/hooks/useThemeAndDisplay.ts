import { useEffect, useRef, useState } from 'react';
import { BRIGHTNESS_MAX, brightnessOf } from '../utils/backlight';
import { extractArtColours, type ArtColours } from '../utils/colorExtractor';
import { setLyricsStyle } from '../utils/lyricsStyle';
import { loadQuietHours, saveQuietHours } from '../utils/quietHours';
import type { QuietHours } from '../utils/quietHours';
import { getScreenSleep, setScreenSleep } from '../utils/screenSleep';
import type { ScreenSleepMinutes } from '../utils/screenSleep';
import {
  basePalette,
  coverPalette,
  isOldDynamic,
  loadDynamicColour,
  loadThemeColour,
  saveDynamicColour,
  saveThemeColour,
  toThemeColour
} from '../utils/themeColour';
import type { ThemeColour } from '../utils/themeColour';
import type { DeviceConfig } from './useDeviceConfig';
import { DYNAMIC_LINGER_MS, useLingers } from './useLingers';

/** Dynamic's colours: the cover's while it plays (the chosen colour for a grey cover), else what shows with Dynamic off. */
function coverOrChosenPalette(art: ArtColours | null, colour: ThemeColour) {
  return art ? coverPalette(art.dominant, colour) : basePalette(colour);
}

/**
 * How the kiosk looks and when its screen sleeps: the colour, Dynamic, the screen's sleep, quiet hours and brightness,
 * each with what changes it. Once someone owns the kiosk, countdown-server's config has them (the lyrics' look too): the
 * settings save there, and whatever the config says (a change here, one undone, or the server's latest) shows, and is
 * kept locally for starts without the server. Before that the kiosk keeps its own.
 *
 * `artUrl` is the cover of the song shown, whose colours Dynamic follows.
 */
export function useThemeAndDisplay({
  deviceConfig,
  onKiosk,
  isPlaying,
  artUrl
}: Readonly<{ deviceConfig: DeviceConfig; onKiosk: boolean; isPlaying: boolean; artUrl: string | undefined }>) {
  const ownedConfig = deviceConfig.owned ? deviceConfig.config : null;
  const style = ownedConfig?.style;
  const display = ownedConfig?.display;
  // Colours read from the album art, which Dynamic follows.
  const [artColours, setArtColours] = useState<ArtColours | null>(null);
  const [localScreenSleep, setLocalScreenSleep] = useState(getScreenSleep);
  const [localThemeColour, setLocalThemeColour] = useState(loadThemeColour);
  const screenSleepMinutes = display?.sleep_minutes ?? localScreenSleep;
  const themeColour = style ? toThemeColour(style.colour) : localThemeColour;
  // Dynamic, on or off, beside the colour. The server's config can still say the old Dynamic colour, which turns it on
  // over the default colour.
  const [localDynamic, setLocalDynamic] = useState(loadDynamicColour);
  const dynamicColour = style ? style.dynamic || isOldDynamic(style.colour) : localDynamic;
  // With Dynamic on, the colours follow the album art while music plays, and fade back to the chosen colour once it
  // has stopped for a while.
  const liveArt = useLingers(isPlaying, DYNAMIC_LINGER_MS) ? artColours : null;
  const dynamicVars = dynamicColour ? coverOrChosenPalette(liveArt, themeColour) : undefined;
  // Only Dynamic shows the cover's colours, and reading them decodes the whole cover.
  useEffect(() => {
    if (!dynamicColour) return;
    let current = true;
    void extractArtColours(artUrl).then(colours => {
      // A slow read for the previous song must not replace the colours of the one now playing.
      if (current) setArtColours(colours);
    });
    return () => {
      current = false;
    };
  }, [artUrl, dynamicColour]);
  useEffect(() => {
    if (!style) return;
    saveThemeColour(toThemeColour(style.colour));
    saveDynamicColour(style.dynamic || isOldDynamic(style.colour));
  }, [style]);
  useEffect(() => {
    if (display) setScreenSleep(display.sleep_minutes);
  }, [display]);
  // The lyrics' size and alignment: the server's once someone owns the kiosk (Settings > Spotify saves them there),
  // kept locally for starts without it.
  const lyricsLook = ownedConfig?.lyrics;
  useEffect(() => {
    if (lyricsLook) setLyricsStyle(lyricsLook);
  }, [lyricsLook]);
  const changeThemeColour = (colour: ThemeColour) => {
    if (style) {
      // Over the old Dynamic colour, Dynamic stays on.
      deviceConfig.save('style', { ...style, colour, dynamic: dynamicColour });
      return;
    }
    setLocalThemeColour(colour);
    saveThemeColour(colour);
  };
  const changeDynamicColour = (on: boolean) => {
    if (style) {
      deviceConfig.save('style', { ...style, colour: themeColour, dynamic: on });
      return;
    }
    setLocalDynamic(on);
    saveDynamicColour(on);
  };
  const changeScreenSleep = (minutes: ScreenSleepMinutes) => {
    if (display) {
      deviceConfig.save('display', { ...display, sleep_minutes: minutes });
      return;
    }
    setLocalScreenSleep(minutes);
    setScreenSleep(minutes);
  };
  // Quiet hours: the server's once someone owns the kiosk, kept locally for starts without it. Hours set on the kiosk
  // before the server kept them are handed to it once.
  const [localQuietHours, setLocalQuietHours] = useState(loadQuietHours);
  const serverQuietHours = display?.quiet_hours;
  const quietHours = serverQuietHours ?? localQuietHours;
  useEffect(() => {
    if (serverQuietHours) saveQuietHours(serverQuietHours);
  }, [serverQuietHours]);
  const saveConfigSection = deviceConfig.save;
  const hasHandedQuietHoursRef = useRef(false);
  useEffect(() => {
    if (!display || display.quiet_hours || !localQuietHours.on || hasHandedQuietHoursRef.current) return;
    hasHandedQuietHoursRef.current = true;
    saveConfigSection('display', { ...display, quiet_hours: localQuietHours });
  }, [display, localQuietHours, saveConfigSection]);
  const changeQuietHours = (hours: QuietHours) => {
    // Kept locally too, so the change holds with a server that predates quiet hours and answers without them.
    setLocalQuietHours(hours);
    saveQuietHours(hours);
    if (display) deviceConfig.save('display', { ...display, quiet_hours: hours });
  };
  // The brightness setting, on a kiosk whose panel has a backlight the Pi can set (utils/backlight).
  const hasBacklight = onKiosk && ownedConfig?.brightness_control === true;
  const brightness = display ? brightnessOf(display) : BRIGHTNESS_MAX;
  const changeBrightness = (percent: number) => {
    if (display) deviceConfig.save('display', { ...display, brightness: percent });
  };
  return {
    themeColour,
    dynamicColour,
    /** The page's colours while Dynamic is on, as CSS variables. */
    dynamicVars,
    screenSleepMinutes,
    quietHours,
    hasBacklight,
    brightness,
    changeThemeColour,
    changeDynamicColour,
    changeScreenSleep,
    changeQuietHours,
    changeBrightness
  };
}
